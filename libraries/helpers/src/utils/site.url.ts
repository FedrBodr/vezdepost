// The browser has no such variables, components pass siteUrl of useVariables()

// Our site with the guides: SITE_URL, without the slash at the end
export const siteUrl = (value?: string) => {
  return (value || 'https://vezdepost.ru').replace(/\/+$/, '');
};

// The app itself, server side only
export const appUrl = () => {
  return process.env.FRONTEND_URL || 'https://app.vezdepost.ru';
};

// An address the way people read it: "vezdepost.ru", "help@example.com"
export const urlLabel = (url: string) => {
  return url
    .replace(/^(https?:\/\/|mailto:)/i, '')
    .replace(/\?.*$/, '')
    .replace(/\/+$/, '');
};
