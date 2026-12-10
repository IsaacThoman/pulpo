import { useEffect } from 'react'
import i18n from './index'
import { loadSpanishUi } from './spanish-ui'
import { useSettings } from '@/stores/settings'

export function I18nBridge() {
  const language = useSettings((state) => state.language)

  useEffect(() => {
    let active = true
    const apply = async () => {
      if (language === 'es-ES') await loadSpanishUi()
      if (active) await i18n.changeLanguage(language)
    }
    void apply()
    return () => { active = false }
  }, [language])

  return null
}
