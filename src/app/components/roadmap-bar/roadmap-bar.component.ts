import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';

/**
 * Prototype only. The prototype shows the full vision; this strip tells developers which parts of a
 * screen have an open ticket in the next three sprints. Open tickets as of 31 Dec 2026, from the
 * ECH board (S1 29 Dec to 11 Jan, S2 12 to 25 Jan, S3 from 26 Jan). Update it at each sprint change.
 */
interface Item { sprint: 'S1' | 'S2' | 'S3'; key: string; what: string }
const t = (sprint: Item['sprint'], n: number, what: string): Item => ({ sprint, key: `ECH-${n}`, what });

const STATUS = [t('S1', 245, 'One status list'), t('S1', 246, 'Who hung up'), t('S1', 248, 'Retry keeps the earlier call'), t('S2', 251, 'Positive or negative')];
const SCREENS: Record<string, Item[]> = {
  overview: STATUS,
  calls: STATUS,
  metrics: [],
  agents: [t('S1', 193, 'Input and output converters'), t('S1', 260, 'Campaign hook'), t('S1', 261, 'Scheduled hook runs'), t('S1', 262, 'Report emails'), t('S2', 44, 'Webhooks'), t('S3', 30, 'Safe editing, versions, publish'), t('S3', 189, 'Supplier lookup by ID')],
  campaigns: [t('S1', 28, 'Stop, pause, resume'), t('S1', 193, 'Converters'), t('S1', 260, 'Campaign hook'), t('S2', 181, 'Match sheet, preview lookups'), t('S3', 49, 'Calling hours'), t('S3', 61, 'PaaS OMT upload, group by supplier')],
  'follow-ups': [],
  team: [t('S1', 109, 'Workspace access 1/2'), t('S1', 205, 'Customer roles (4 in the ticket)'), t('S2', 110, 'Workspace access 2/2')],
  settings: [t('S1', 191, 'Plan and minutes'), t('S3', 49, 'Calling hours')],
  console: [],
  playground: [],
};
const HIDE_KEY = 'echo.roadmap.hidden';

@Component({
  selector: 'app-roadmap-bar',
  standalone: true,
  template: `
    @if (items(); as list) {
      <aside class="rm" aria-label="Prototype roadmap">
        @if (!hidden()) {
          <b>Near term</b>
          @for (i of list; track i.key) {
            <a class="rm-i" [href]="'https://moglix.atlassian.net/browse/' + i.key" target="_blank" rel="noopener"><span class="rm-s">{{ i.sprint }}</span>{{ i.what }} <small>{{ i.key }}</small></a>
          } @empty {
            <span>No open ticket in the next three sprints.</span>
          }
          <span class="rm-later">{{ list.length ? 'Anything else here is later.' : 'This screen is later.' }}</span>
        }
        <button type="button" class="rm-t" (click)="toggle()">{{ hidden() ? 'Show roadmap' : 'Hide' }}</button>
      </aside>
    }
  `,
  styles: [`
    .rm { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 12px 24px 0; padding: 6px 10px; border: 1px dashed var(--ds-border); border-radius: var(--ds-r-md); font-size: var(--ds-fs-sm); color: var(--ds-text-placeholder); }
    b { color: var(--ds-text); font-weight: 650; }
    .rm-i { display: inline-flex; align-items: center; gap: 5px; padding: 1px 7px; border: 1px solid var(--ds-border); border-radius: var(--ds-r-md); color: var(--ds-text); text-decoration: none; }
    .rm-s { font-family: var(--ds-mono); font-size: var(--ds-fs-xs); font-weight: 600; }
    .rm-t { margin-left: auto; background: none; border: 0; cursor: pointer; color: inherit; font: inherit; text-decoration: underline; }
  `],
})
export class RoadmapBarComponent {
  private router = inject(Router);
  private url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map((e) => (e as NavigationEnd).urlAfterRedirects)), { initialValue: this.router.url });
  /** null on screens with no roadmap note (documentation, supplier page). */
  items = computed<Item[] | null>(() => SCREENS[this.url().split(/[?#]/)[0].split('/')[1]] ?? null);
  hidden = signal(localStorage.getItem(HIDE_KEY) === '1');

  toggle(): void {
    this.hidden.update((h) => !h);
    localStorage.setItem(HIDE_KEY, this.hidden() ? '1' : '0');
  }
}
