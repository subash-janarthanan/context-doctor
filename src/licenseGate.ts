import * as vscode from 'vscode';
import { LicenseInfo, verifyLicense } from './core/license';

const SECRET_KEY = 'contextDoctor.licenseKey';

/** Pro unlocking: free users see a capped number of lint findings; Pro is unlimited. The key is kept in VS Code SecretStorage. */
export class LicenseGate {
  private info: LicenseInfo = { valid: false };
  private readonly emitter = new vscode.EventEmitter<void>();
  /** Fires after a license key is accepted, so views can lift free-tier limits immediately. */
  readonly onDidChange = this.emitter.event;

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  async init(): Promise<void> {
    const key = await this.ctx.secrets.get(SECRET_KEY);
    this.info = key ? verifyLicense(key) : { valid: false };
  }

  get isPro(): boolean {
    return this.info.valid;
  }

  async activate(): Promise<void> {
    const key = await vscode.window.showInputBox({
      title: 'Activate Context Doctor Pro',
      prompt: 'Paste the license key from your purchase email',
      password: true,
      ignoreFocusOut: true
    });
    if (!key) {
      return;
    }
    const result = verifyLicense(key);
    if (!result.valid) {
      void vscode.window.showErrorMessage(`License not accepted: ${result.reason ?? 'invalid'}.`);
      return;
    }
    await this.ctx.secrets.store(SECRET_KEY, key.trim());
    this.info = result;
    this.emitter.fire();
    void vscode.window.showInformationMessage(
      `Context Doctor Pro activated${result.email ? ` for ${result.email}` : ''}. Thank you!`
    );
  }

  /** Pro-only feature check; shows an upsell and returns false for free users. */
  async requirePro(feature: string): Promise<boolean> {
    if (this.isPro) {
      return true;
    }
    const pick = await vscode.window.showInformationMessage(
      `${feature} is a Context Doctor Pro feature.`,
      'Activate license'
    );
    if (pick === 'Activate license') {
      await this.activate();
    }
    return this.isPro;
  }
}
