import { setTimeout as delay } from "node:timers/promises";

import { SYSTEM_PROXY_VARIABLE } from "@linger/local-installation/service-proxy";

// The voice websocket the services open; a PAC script is evaluated for it.
const SONIOX_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
// A PAC or WPAD lookup can take seconds; startup never waits longer.
const RESOLVE_TIMEOUT_MS = 1_500;

/**
 * The proxy URL for Chromium's first choice in a resolveProxy answer such as
 * "PROXY 127.0.0.1:7890; DIRECT". DIRECT and SOCKS give none: the services'
 * proxy support tunnels through HTTP proxies only.
 */
export function proxyUrlFromResolution(resolution: string): string | undefined {
  const [scheme, address] = (resolution.split(";")[0] ?? "")
    .trim()
    .split(/\s+/);
  if (!address) return undefined;
  if (scheme === "PROXY") return `http://${address}`;
  if (scheme === "HTTPS") return `https://${address}`;
  return undefined;
}

export interface SystemProxy {
  /** Variables for the installer that starts the services. */
  readonly env: Record<string, string>;
  /** For the log only; never the address. */
  readonly source:
    | "environment"
    | "login shell"
    | "system"
    | "none"
    | "unavailable";
}

/**
 * The proxy URL in a proxy variable, when it names an HTTP proxy; the
 * services' proxy support tunnels through HTTP proxies only.
 */
function proxyFromVariables(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  for (const name of ["HTTPS_PROXY", "https_proxy"]) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * The system proxy for the installer, as `LINGER_SYSTEM_HTTPS_PROXY`, which
 * passes it only to TeamHub and node-services. A proxy the person set in the
 * app's environment wins and is inherited as it is.
 *
 * From the Dock or Finder the app does not start in the login shell, so a
 * proxy set in the shell profile (`~/.zshrc`) is in none of the app's
 * variables; the login shell's environment, when given, is read next and
 * its proxy is passed under the system proxy's name.
 */
export async function systemProxy(
  env: NodeJS.ProcessEnv,
  resolveProxy: ((url: string) => Promise<string>) | undefined,
  timeoutMs = RESOLVE_TIMEOUT_MS,
  loginEnv?: Promise<Readonly<Record<string, string>> | undefined>,
): Promise<SystemProxy> {
  if (proxyFromVariables(env)) return { env: {}, source: "environment" };
  if (loginEnv) {
    // The login shell lookup has its own timeout and resolves to undefined
    // when it fails; a rejection is still not a reason to skip the system.
    const proxy = proxyFromVariables(
      (await loginEnv.catch(() => undefined)) ?? {},
    );
    if (proxy)
      return {
        env: { [SYSTEM_PROXY_VARIABLE]: proxy },
        source: "login shell",
      };
  }
  if (!resolveProxy) return { env: {}, source: "none" };
  const timeout = new AbortController();
  try {
    const resolution = await Promise.race([
      resolveProxy(SONIOX_URL),
      delay(timeoutMs, undefined, { ref: false, signal: timeout.signal }),
    ]);
    if (resolution === undefined) return { env: {}, source: "unavailable" };
    const proxy = proxyUrlFromResolution(resolution);
    return proxy
      ? { env: { [SYSTEM_PROXY_VARIABLE]: proxy }, source: "system" }
      : { env: {}, source: "none" };
  } catch {
    return { env: {}, source: "unavailable" };
  } finally {
    timeout.abort();
  }
}
