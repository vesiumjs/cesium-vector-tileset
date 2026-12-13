import { ref } from 'vue';

export const language = ref(new URLSearchParams(location.search).get('lang') === 'en'
  ? 'en'
  : 'zh');

export function t(chinese: string, english: string): string {
  return language.value === 'en'
    ? english
    : chinese;
}
