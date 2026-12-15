/** vscode glue for first-send host confirmation. Logic is in security/hostTrust. */
import * as vscode from 'vscode';
import { ApiRequest } from '../model/schema';
import { VarMap } from '../model/variables';
import { addTrusted, buildPromptMessage, collectUntrusted, TRUSTED_HOSTS_KEY } from '../security/hostTrust';

export function getTrustedHosts(ctx: vscode.ExtensionContext): string[] {
  const v = ctx.workspaceState.get<unknown>(TRUSTED_HOSTS_KEY, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export async function setTrustedHosts(ctx: vscode.ExtensionContext, hosts: string[]): Promise<void> {
  await ctx.workspaceState.update(TRUSTED_HOSTS_KEY, hosts);
}

/** Resolve true if every request may be sent. Prompts once for all untrusted origins. */
export async function confirmHosts(
  ctx: vscode.ExtensionContext,
  reqs: { name: string; request: ApiRequest }[],
  maps: VarMap[],
): Promise<boolean> {
  if (!vscode.workspace.getConfiguration('plainwire').get<boolean>('confirmNewHosts', true)) return true;
  const untrusted = collectUntrusted(reqs, maps, getTrustedHosts(ctx));
  if (!untrusted.length) return true;
  const once = 'Allow once';
  const always = untrusted.length === 1 ? 'Always allow this host' : 'Always allow these hosts';
  const pick = await vscode.window.showWarningMessage(
    untrusted.length === 1 ? 'Send to a new host?' : 'Send to new hosts?',
    { modal: true, detail: buildPromptMessage(untrusted) },
    once,
    always,
  );
  if (pick === always) {
    await setTrustedHosts(ctx, addTrusted(getTrustedHosts(ctx), untrusted.map((u) => u.origin)));
    return true;
  }
  return pick === once;
}

/** True when sending these requests would show the new-host confirmation (no prompt). */
export function hostsNeedConfirmation(
  ctx: vscode.ExtensionContext,
  reqs: { name: string; request: ApiRequest }[],
  maps: VarMap[],
): boolean {
  if (!vscode.workspace.getConfiguration('plainwire').get<boolean>('confirmNewHosts', true)) return false;
  return collectUntrusted(reqs, maps, getTrustedHosts(ctx)).length > 0;
}
