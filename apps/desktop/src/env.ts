const deprecatedLogged = new Set<string>();

export interface DeprecatedEnvNotice {
  legacyName: string;
  primaryName: string;
}

const pendingNotices: DeprecatedEnvNotice[] = [];

export function getEnvWithFallback(
  primaryName: string,
  legacyName: string,
): string | undefined {
  const primary = process.env[primaryName]?.trim();
  if (primary) {
    return primary;
  }

  const legacy = process.env[legacyName]?.trim();
  if (legacy) {
    if (!deprecatedLogged.has(legacyName)) {
      deprecatedLogged.add(legacyName);
      pendingNotices.push({ legacyName, primaryName });
      console.warn(
        `[kandeladesk] Environment variable "${legacyName}" is deprecated; use "${primaryName}" instead.`,
      );
    }
    return legacy;
  }

  return undefined;
}

export function drainDeprecatedEnvNotices(): DeprecatedEnvNotice[] {
  return pendingNotices.splice(0, pendingNotices.length);
}
