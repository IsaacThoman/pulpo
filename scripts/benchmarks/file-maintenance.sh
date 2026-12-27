#!/usr/bin/env bash
# Run from each checkout's root after building contracts and client-core.
# Set LARGE_ACCOUNT=1 for one owner with a million files.
# Requires local PostgreSQL 17 with pgvector, Redis and Node with tsx.
set -euo pipefail
test -f apps/server/src/maintenance.ts
scratch=$(mktemp -d /tmp/pulpo-maintenance.XXXXXX)
cleanup() {
  if [[ -n ${redis_pid:-} ]]; then
    kill "$redis_pid" 2>/dev/null || true
    wait "$redis_pid" || true
  fi
  if [[ -f $scratch/db/postmaster.pid ]]; then pg_ctl -D "$scratch/db" -m fast stop; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
initdb -U pulpo -D "$scratch/db" --no-locale --encoding=UTF8 >/dev/null
pg_ctl -D "$scratch/db" -o "-k $scratch -h '' -p 57532" -l "$scratch/pg.log" start
port=$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })')
redis-server --port "$port" --bind 127.0.0.1 --save '' --appendonly no --dir "$scratch" --logfile "$scratch/redis.log" &
redis_pid=$!
# Isolate the worker from any configured databases, storage or other services.
worker() {
  env -i LARGE_ACCOUNT="${LARGE_ACCOUNT:-0}" PATH="$PATH" HOME="$scratch" NODE_ENV=test STORAGE_DRIVER=local STORAGE_LOCAL_PATH="$scratch/objects" \
    POSTGRES_HOST="$scratch" POSTGRES_PORT=57532 POSTGRES_USER=pulpo POSTGRES_DATABASE=postgres \
    REDIS_URL="redis://127.0.0.1:$port" DATABASE_POOL_MAX="$pool" node --import tsx "$@"
}
pool=2
worker apps/server/src/database/migrate.ts >/dev/null
kill -0 "$redis_pid"
pool=1
worker --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { queryClient as q } from './apps/server/src/database/client.ts'
import { resumeAccountDeletions } from './apps/server/src/account/deletion.ts'
import { cleanupFiles, convertMisnamedDocs } from './apps/server/src/files/tree-service.ts'
import { scheduleStaleDocCompactions } from './apps/server/src/files/doc-store.ts'
import { runCleanup } from './apps/server/src/maintenance.ts'

assert.equal((await q`show data_directory`)[0].data_directory, process.env.POSTGRES_HOST + '/db')
const large = process.env.LARGE_ACCOUNT === '1'
await q`insert into users(id, email, name, username)
  select md5('user'||i)::uuid, 'u'||i||'@example.invalid', 'User '||i, 'user'||i from generate_series(1,1000) i`
await q`insert into file_nodes(id, owner_user_id, kind, name, object_key, created_at)
  select md5('node'||i)::uuid, md5('user'||(1+(i-1)%${large ? 1 : 1000}::int))::uuid,
    case when k<5 then 'doc' when k<7 then 'folder' else 'blob' end,
    'Project notes '||i||case when k<5 then '.md' when k<7 then '' else '.pdf' end,
    case when k>=7 then 'files/'||i end, now()-i*interval '1 minute'
  from (select i, ((i-1)/1000)%20 k from generate_series(1,${large ? 1000000 : 200000}::int) i) s`
await q`insert into file_docs(node_id, state, state_bytes, schema_version)
  select id, decode('0000','hex'), 2, 1 from file_nodes where kind='doc'`
await q`update file_nodes set status='pending', created_at=now()
  where id in (select id from file_nodes where kind='blob' limit 100)`
await q`update file_nodes set trashed_at=now(), trash_root_id=id
  where id in (select id from file_nodes where kind='blob' and status='ready' limit 500)`
await q`vacuum analyze file_nodes`
await q`vacuum analyze file_docs`
await q`analyze users`

async function stats() {
  await q`select pg_stat_force_next_flush()`
  return (await q`select seq_tup_read, heap_blks_hit, heap_blks_read
    from pg_stat_user_tables join pg_statio_user_tables using(relid)
    where pg_stat_user_tables.relname='file_nodes'`)[0]
}

async function measure(label, fn) {
  for (let i = 0; i < 4; i++) await fn(i)
  const before = await stats()
  const samples = []
  for (let i = 4; i < 25; i++) {
    const start = performance.now()
    await fn(i)
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  const after = await stats()
  console.log(label, {
    medianMs: samples[10], p95Ms: samples[19],
    perCall: Object.fromEntries(Object.keys(before).map(k => [k, (after[k] - before[k]) / samples.length])),
  })
}
await measure('idle cleanup', async () => { await resumeAccountDeletions(); await runCleanup() })

await measure('file maintenance', async () => {
  await cleanupFiles()
  assert.equal(await convertMisnamedDocs(), 0)
  await scheduleStaleDocCompactions()
})

// On the migrated schema, alternate the order within each pair to reduce load drift.
// Each transaction rolls back both its writes and any index drops on this private DB.
if (!(await q`select to_regclass('file_nodes_misnamed_doc_idx') as idx`)[0].idx) process.exit(0)
async function measureWrites(label, fn) {
  const samples = [[], []]
  for (let i = 0; i < 35; i++) {
    for (const indexed of (i % 2 ? [0, 1] : [1, 0])) {
      await q`begin`
      try {
        if (!indexed) await q`drop index file_nodes_pending_created_idx, file_nodes_misnamed_doc_idx`
        const start = performance.now()
        await fn(i)
        if (i >= 4) samples[indexed].push(performance.now() - start)
      } finally {
        await q`rollback`
      }
    }
  }
  const median = ms => [...ms].sort((a, b) => a - b)[15]
  console.log(label, {
    beforeMs: median(samples[0]), afterMs: median(samples[1]),
    pairedDeltaMs: median(samples[1].map((ms, i) => ms - samples[0][i])),
  })
}

// Bulk SQL stresses index maintenance without timing HTTP, object storage or Yjs.
for (const kind of ['doc', 'blob']) {
  await measureWrites(kind === 'doc' ? 'insert + rename 1000 docs' : 'insert + confirm 1000 uploads', async i => {
    const prefix = kind + i + '-'
    const rows = await q`insert into file_nodes(id, owner_user_id, kind, name, object_key, status)
      select md5(${prefix}||j)::uuid, md5('user'||j)::uuid, ${kind},
        ${prefix}||j||${kind === 'doc' ? '.md' : '.pdf'},
        case when ${kind}::text='blob' then 'files/'||${prefix}||j end,
        ${kind === 'doc' ? 'ready' : 'pending'}
      from generate_series(1,1000) j returning id`
    const ids = rows.map(row => row.id)
    if (kind === 'doc') await q`update file_nodes set name='New '||name where id=any(${ids}::uuid[])`
    else await q`update file_nodes set status='ready', checksum=repeat('a',43), updated_at=now() where id=any(${ids}::uuid[])`
  })
}
process.exit(0)
JS
