import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { ApiService } from '../services/api.service';
import { AuthService } from '../services/auth.service';

/** Only org admins, platform admins, and campaign managers may access run-only routes (console, new campaign). */
export const runGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const api = inject(ApiService);
  const router = inject(Router);
  if (!auth.isAuthenticated()) return router.parseUrl('/login');
  if (!auth.me()) {
    try {
      auth.setMe(await api.me());
    } catch {
      return router.parseUrl('/login');
    }
  }
  return auth.canRun() ? true : router.parseUrl('/overview');
};
