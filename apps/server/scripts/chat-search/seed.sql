-- 20,000 chats for the search user, plus 10% unrelated traffic.
insert into users (id, email, name, username)
select md5('u'||n)::uuid, 'tester'||n||'@example.invalid', 'Tester', 'tester'||n from generate_series(1,2) n;
insert into provider_connections (id, name, encrypted_api_key) values (md5('provider')::uuid, 'Bench', 'fixture');
insert into models (id, provider_connection_id, upstream_model_id, name, context_window, max_output_tokens)
values ('fixture', md5('provider')::uuid, 'fixture', 'fixture', 4096, 1024);

insert into chats (id, user_id, model_id, title, sort_order, updated_at, temporary, deleted_at, expires_at)
select md5('c'||n)::uuid, md5('u'||(1+(n>20000)::int))::uuid, 'fixture',
  case when n%137=0 then 'Project review ' when n%41=0 then 'Review notes ' else 'Daily notes ' end||n,
  -n, '2026-01-01'::timestamptz+n*interval '1 minute', n%97=0,
  case when n%211=0 then now() end, case when n%223=0 then now()-interval '1 day' end
from generate_series(1,22000) n;

insert into responses (id, chat_id, user_id, model_id, status, input, search_vector, deleted_at, created_at)
select md5('r'||n)::uuid, md5('c'||((n-1)/10+1))::uuid, md5('u'||(1+(n>200000)::int))::uuid,
  'fixture', 'completed', '[]',
  to_tsvector('simple', 'Here are the suggested improvements for your code sample '||n||
    case when ((n-1)/10)%4=0 and n%10<6 then ' project' else '' end ||
    case when n%20=1 then ' deploy' else '' end ||
    case when n%47=0 then ' review' else '' end ||
    case when n%9973=0 then ' neptune' else '' end),
  case when n%113=0 then now() end, '2026-01-01'::timestamptz+n*interval '6 seconds'
from generate_series(1,220000) n;

-- A small account on the same server, with the same 10 responses per chat.
insert into users (id, email, name, username) values (md5('small')::uuid, 'small@example.invalid', 'Small', 'small');
insert into chats (id, user_id, model_id, title, updated_at)
select md5('small'||title)::uuid, md5('small')::uuid, model_id, title, updated_at from chats
where user_id=md5('u1')::uuid order by updated_at desc limit 20;
insert into responses (id, chat_id, user_id, model_id, status, input, search_vector)
select md5('small'||r.id)::uuid, s.id, s.user_id, r.model_id, r.status, r.input, r.search_vector
from chats s join chats c on c.title=s.title and c.user_id=md5('u1')::uuid
join responses r on r.chat_id=c.id where s.user_id=md5('small')::uuid;
vacuum analyze chats;
vacuum analyze responses;
