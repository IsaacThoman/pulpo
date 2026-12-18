import { describe, expect, it } from 'vitest'
import { LOCKED_SETTINGS, missingLocks, registryModifications } from './profile.js'

describe('locked LibreOffice profile', () => {
  it('locks macros, links, fields, recalculation and the network', () => {
    const names = LOCKED_SETTINGS.map((setting) => `${setting.path.split('/').pop()}/${setting.name}=${setting.value}`)
    expect(names).toEqual(expect.arrayContaining([
      'Scripting/DisableMacrosExecution=true', 'Scripting/MacroSecurityLevel=3', 'Scripting/BlockUntrustedRefererLinks=true',
      'Update/Link=2', 'Update/Link=1', 'Update/Field=false', 'Load/OOXMLRecalcMode=1', 'Load/ODFRecalcMode=1',
      'Settings/ooInetProxyType=1', 'Settings/ooInetHTTPProxyPort=9', 'Settings/ooInetHTTPSProxyPort=9',
    ]))
  })

  it('finds every lock in the file it writes, and reports the ones LibreOffice dropped or changed', () => {
    const written = registryModifications()
    expect(missingLocks(written)).toEqual([])
    const dropped = written.replace(/<item[^\n]*DisableMacrosExecution[^\n]*\n/, '')
    expect(missingLocks(dropped)).toEqual(['/org.openoffice.Office.Common/Security/Scripting/DisableMacrosExecution'])
    const changed = written.replace('<prop oor:name="ooInetHTTPProxyPort" oor:op="fuse"><value>9</value>', '<prop oor:name="ooInetHTTPProxyPort" oor:op="fuse"><value>8080</value>')
    expect(missingLocks(changed)).toEqual(['/org.openoffice.Inet/Settings/ooInetHTTPProxyPort'])
  })
})
