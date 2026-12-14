import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import enUS from './locales/en-US'
import esES from './locales/es-ES'
import { loadSpanishUi } from './spanish-ui'

export const resources = {
  'en-US': { translation: enUS },
  'es-ES': { translation: esES },
} as const

void i18n
  .use(initReactI18next)
  .init({
    resources,
    lng: 'en-US',
    fallbackLng: 'en-US',
    supportedLngs: ['en-US', 'es-ES'],
    interpolation: { escapeValue: false },
    returnNull: false,
  })

// Ensure the lazy-loaded Spanish UI dictionary is ready before `languageChanged` triggers re-renders.
const baseChangeLanguage = i18n.changeLanguage.bind(i18n)
i18n.changeLanguage = ((lng?: string, callback?: Parameters<typeof i18n.changeLanguage>[1]) => {
  if (lng === 'es-ES') {
    return loadSpanishUi().then(() => baseChangeLanguage(lng, callback))
  }
  return baseChangeLanguage(lng, callback)
}) as typeof i18n.changeLanguage

export default i18n
