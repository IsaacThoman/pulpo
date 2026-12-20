import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import enUS from './locales/en-US'
import { loadSpanishCatalog, loadSpanishUi } from './spanish-ui'

export const resources = {
  'en-US': { translation: enUS },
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

// Ensure the lazy-loaded Spanish catalog and UI dictionary are ready before `languageChanged` triggers re-renders.
const baseChangeLanguage = i18n.changeLanguage.bind(i18n)
i18n.changeLanguage = ((lng?: string, callback?: Parameters<typeof i18n.changeLanguage>[1]) => {
  if (lng === 'es-ES') {
    const loadCatalog = i18n.hasResourceBundle('es-ES', 'translation')
      ? Promise.resolve()
      : loadSpanishCatalog().then((catalog) => {
        i18n.addResourceBundle('es-ES', 'translation', catalog, true, true)
      })
    return Promise.all([loadSpanishUi(), loadCatalog]).then(() => baseChangeLanguage(lng, callback))
  }
  return baseChangeLanguage(lng, callback)
}) as typeof i18n.changeLanguage

export default i18n
