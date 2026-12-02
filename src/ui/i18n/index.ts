import { en, type Strings } from './en';
const dict: Strings = en;
export function t(key: keyof Strings): string {
  return dict[key] ?? key;
}
