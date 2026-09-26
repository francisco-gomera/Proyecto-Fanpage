import React from 'react';

function isAllowedFacebookUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch';
  } catch {
    return false;
  }
}

export function FacebookExternalLink({
  url,
  className,
  style,
  children = 'Ver en Facebook ↗',
}: {
  url: string | null | undefined;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  if (!isAllowedFacebookUrl(url)) {
    return null;
  }

  return (
    <a href={url!} target="_blank" rel="noopener noreferrer" className={className} style={style}>
      {children}
    </a>
  );
}
