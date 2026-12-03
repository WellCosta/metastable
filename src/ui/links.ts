// Where people go from the app. One place, so the header icon, Help menu and About dialog agree.
export const REPO_URL = 'https://github.com/WellCosta/metastable';

export const LINKS = {
  repo: REPO_URL,
  issues: `${REPO_URL}/issues/new`,
  discussions: `${REPO_URL}/discussions`,
  security: `${REPO_URL}/security/policy`,
  releases: `${REPO_URL}/releases`,
  license: `${REPO_URL}/blob/main/LICENSE`,
} as const;
