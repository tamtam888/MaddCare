import { createContext, useContext } from 'react';
import { LANGUAGES } from './translations';

export const LanguageContext = createContext({
  lang: 'en',
  dir: 'ltr',
  setLang: () => {},
  t: (key) => key,
  languages: LANGUAGES,
});

export function useLanguage() { return useContext(LanguageContext); }
