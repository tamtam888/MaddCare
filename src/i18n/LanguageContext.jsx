// src/i18n/LanguageContext.jsx
import { useCallback, useEffect, useState } from 'react';
import { LANGUAGES, t as translate } from './translations';

const STORAGE_KEY = 'mc_ui_lang';

import { LanguageContext } from './languageState';
export { useLanguage } from './languageState';

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      const match = stored && LANGUAGES.find((l) => l.code === stored);
      if (match) {
        // Stamp dir/lang on <html> before the first React paint so the
        // CSS [dir="rtl"] .app-shell rule fires immediately on load.
        document.documentElement.setAttribute('dir', match.dir);
        document.documentElement.setAttribute('lang', match.code);
        return stored;
      }
    } catch { /* Language remains available without persistent storage. */ }
    return 'en';
  });

  const langConfig = LANGUAGES.find((l) => l.code === lang) || LANGUAGES[0];
  const dir = langConfig.dir;

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch { /* Language remains available without persistent storage. */ }
    document.documentElement.setAttribute('dir', dir);
    document.documentElement.setAttribute('lang', lang);
  }, [lang, dir]);

  const setLang = (code) => {
    if (LANGUAGES.find((l) => l.code === code)) {
      setLangState(code);
    }
  };

  const tFn = useCallback((key) => translate(lang, key), [lang]);

  return (
    <LanguageContext.Provider value={{ lang, dir, setLang, t: tFn, languages: LANGUAGES }}>
      {children}
    </LanguageContext.Provider>
  );
}


