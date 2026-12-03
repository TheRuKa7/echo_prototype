import { Component, inject, signal } from '@angular/core';
import { EchoMarkComponent } from '../echo-mark/echo-mark.component';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { ApiService } from '../../services/api.service';
import { environment } from '../../../environments/environment';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [EchoMarkComponent, FormsModule],
  styles: [`
    .sso-stack { display: grid; gap: 8px; margin-top: 16px; }
    .sso-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 10px;
      width: 100%; height: 38px; padding: 0 14px;
      border-radius: var(--ds-r-md, 8px); border: 1px solid var(--ds-border-strong, var(--line-strong));
      background: var(--ds-surface, #fff); color: var(--ds-text, #0f172a);
      font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
      transition: background .12s ease, border-color .12s ease;
    }
    .sso-btn:hover:not(:disabled) { background: var(--ds-hover, #f8fafc); border-color: var(--ds-text-muted, #94a3b8); }
    .sso-btn:disabled { opacity: .6; cursor: not-allowed; }
    .sso-div {
      display: flex; align-items: center; gap: 10px; margin: 14px 0 4px;
      font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--ds-text-muted, #64748b);
    }
    .sso-div::before, .sso-div::after { content: ''; flex: 1; height: 1px; background: var(--ds-border, #e2e8f0); }
    .field-err { font-size: 11.5px; color: var(--ds-danger-fg, #dc2626); margin-top: 4px; }
  `],
  template: `
    <div class="gate">
      <form class="gate-card" (ngSubmit)="submit()" novalidate>
        <div class="sb-brand" style="--sb-ink: var(--ds-text); --sb-mute: var(--ds-text-muted)">
          <app-echo-mark mode="intro" [size]="44"></app-echo-mark>
          <span class="sb-txt" style="opacity: 1"><b>Echo</b><small>by Vanik</small></span>
        </div>
        <h1 style="margin: 16px 0 0; font-size: 20px; line-height: 1.3">Sign in</h1>

        <div class="sso-stack">
          <button type="button" class="sso-btn" [disabled]="busy()" (click)="signInSso('microsoft')">
            <svg width="16" height="16" viewBox="0 0 21 21" aria-hidden="true">
              <rect x="1" y="1" width="9" height="9" fill="#f25022"/>
              <rect x="11" y="1" width="9" height="9" fill="#7fba00"/>
              <rect x="1" y="11" width="9" height="9" fill="#00a4ef"/>
              <rect x="11" y="11" width="9" height="9" fill="#ffb900"/>
            </svg>
            Continue with Microsoft
          </button>
          <button type="button" class="sso-btn" [disabled]="busy()" (click)="signInSso('google')">
            <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"/>
              <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"/>
              <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"/>
              <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"/>
            </svg>
            Continue with Google
          </button>
        </div>

        <div class="sso-div" aria-hidden="true">or</div>

        <div class="field" style="margin-top: 8px">
          <label class="field-label" for="email">Work email</label>
          <input
            id="email"
            class="input"
            type="email"
            autocomplete="username"
            [(ngModel)]="email"
            (blur)="emailTouched.set(true)"
            name="email"
            placeholder="you@company.com"
          />
          @if (emailTouched() && email.trim() && !emailValid) {
            <div class="field-err">Enter a valid email address</div>
          }
        </div>
        <div class="field" style="margin-top: 10px">
          <label class="field-label" for="password">Password</label>
          <input
            id="password"
            class="input"
            type="password"
            autocomplete="current-password"
            [(ngModel)]="password"
            name="password"
            placeholder="Enter password"
          />
        </div>
        @if (error()) { <div class="note bad" role="alert" style="margin-top: 12px">{{ error() }}</div> }
        <button
          type="submit"
          class="btn btn-primary"
          style="width: 100%; margin-top: 14px"
          [disabled]="!canSubmit"
        >
          {{ busy() ? 'Signing in…' : 'Sign in' }}
        </button>
        @if (demo) {
          <button type="button" class="btn btn-ghost btn-sm" style="width: 100%; margin-top: 8px" [disabled]="busy()" (click)="fillDemo()">
            Fill &amp; sign in as demo admin
          </button>
        }
      </form>
    </div>
  `,
})
export class LoginComponent {
  private auth = inject(AuthService);
  private api = inject(ApiService);
  private router = inject(Router);
  readonly demo = environment.demo;
  email = '';
  password = '';
  emailTouched = signal(false);
  error = signal('');
  busy = signal(false);

  get emailValid(): boolean {
    return EMAIL_RE.test(this.email.trim());
  }

  get canSubmit(): boolean {
    return this.emailValid && this.password.trim().length > 0 && !this.busy();
  }

  fillDemo(): void {
    this.email = 'admin@example.com';
    this.password = 'demo1234';
    void this.submit();
  }

  async signInSso(provider: 'microsoft' | 'google'): Promise<void> {
    if (this.busy()) return;
    if (!this.demo) {
      this.error.set(`Single sign-on via ${provider === 'microsoft' ? 'Microsoft' : 'Google'} must be configured in workspace settings.`);
      return;
    }
    const ssoEmail = 'admin@example.com';
    await this.authenticate(() => this.api.login(ssoEmail, '', provider));
  }

  async submit(): Promise<void> {
    if (!this.canSubmit) return;
    await this.authenticate(() => this.api.login(this.email.trim(), this.password));
  }

  private async authenticate(fn: () => Promise<{ access_token: string }>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const { access_token } = await fn();
      this.auth.setAccessToken(access_token);
      const me = await this.api.me();
      this.auth.setMe(me);
      if (me.memberships.length) {
        this.auth.setCurrentOrg(me.memberships[0].org_id);
      } else if (!me.platform_admin) {
        throw new Error('Your account has no organization access yet — ask an admin to add you.');
      }
      this.router.navigate(['/overview']);
    } catch (e: any) {
      this.auth.signOut();
      this.error.set(e.message || 'Login failed');
    } finally {
      this.busy.set(false);
    }
  }
}
