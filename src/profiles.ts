import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readSessions, type ClaudeSession } from "./claude.ts";
import type { Paths } from "./paths.ts";

/** What `herdr agent start --kind claude` runs. */
export const DEFAULT_LAUNCHER = "claude";

/**
 * A Claude Code config directory (`CLAUDE_CONFIG_DIR`) and the command that starts Claude
 * with it. Settings, sessions, folder trust and the login all belong to the directory.
 */
export interface Profile {
  launcher: string;
  /** Claude Code's per-process session files (`<pid>.json`). */
  sessionsDir: string;
  /** Claude Code's global config, which records trusted folders. */
  configFile: string;
}

/** One entry of the `profiles` setting. */
export interface ProfileSetting {
  launcher: string;
  /** Absolute path. */
  configDir: string;
}

export interface ActiveProfiles {
  profiles: Profile[];
  warnings: string[];
}

/**
 * The default profile plus the configured ones.
 *
 * A session file does not say which profile it belongs to; only its folder does. Profiles
 * that share a sessions folder (e.g. through a symlink) are therefore left out: resuming
 * one of their sessions could silently move it to another account.
 */
export function activeProfiles(
  paths: Pick<Paths, "sessionsDir" | "claudeConfigFile">,
  settings: readonly ProfileSetting[],
  platform: NodeJS.Platform = process.platform,
): ActiveProfiles {
  const warnings: string[] = [];
  if (platform === "win32" && settings.length > 0) {
    // herdr's process list does not show there whether something else still runs in the pane,
    // so a launcher could be typed into another program.
    warnings.push("profiles: not supported on Windows yet; ignored");
    settings = [];
  }
  // Naming the default profile explicitly changes nothing: without CLAUDE_CONFIG_DIR its
  // global config is ~/.claude.json, not ~/.claude/.claude.json.
  settings = settings.filter((s) => s.launcher !== DEFAULT_LAUNCHER || real(join(s.configDir, "sessions")) !== real(paths.sessionsDir));
  const configured = settings.map(({ launcher, configDir }): Profile => {
    if (!existsSync(configDir)) warnings.push(`profiles: ${configDir} (${launcher}) does not exist`);
    return { launcher, sessionsDir: join(configDir, "sessions"), configFile: join(configDir, ".claude.json") };
  });

  const standard: Profile = { launcher: DEFAULT_LAUNCHER, sessionsDir: paths.sessionsDir, configFile: paths.claudeConfigFile };
  // `claude` may be configured explicitly, or herdr's server may itself run with the
  // CLAUDE_CONFIG_DIR of a configured profile. The explicit entry describes it then.
  const replaced = configured.some((p) => p.launcher === DEFAULT_LAUNCHER || sameProfile(p, standard));
  const all = replaced ? configured : [standard, ...configured];

  const byFolder = new Map<string, Profile[]>();
  for (const profile of all) {
    const folder = real(profile.sessionsDir);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), profile]);
  }
  const profiles: Profile[] = [];
  for (const group of byFolder.values()) {
    if (group.length === 1) profiles.push(group[0]!);
    else {
      const names = group.map((p) => p.launcher).join(" and ");
      warnings.push(`profiles: ${names} share one sessions folder; their sessions cannot be told apart and are left alone`);
    }
  }
  return { profiles, warnings };
}

export function readAllSessions(profiles: readonly Profile[]): ClaudeSession[] {
  return profiles.flatMap((profile) => readSessions(profile.sessionsDir).map((file) => ({ ...file, profile })));
}

function sameProfile(a: Profile, b: Profile): boolean {
  return real(a.sessionsDir) === real(b.sessionsDir) && real(dirname(a.configFile)) === real(dirname(b.configFile));
}

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path); // nothing there yet, so no sessions to mix up either
  }
}
