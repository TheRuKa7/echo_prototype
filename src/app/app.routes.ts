import { DocsComponent } from './pages/docs/docs.component';
import { Routes } from '@angular/router';
import { authGuard } from './guards/auth.guard';
import { adminGuard } from './guards/admin.guard';
import { runGuard } from './guards/run.guard';
import { LoginComponent } from './components/login/login.component';
import { ShellComponent } from './components/shell/shell.component';
import { OverviewComponent } from './pages/overview/overview.component';
import { MetricsComponent } from './pages/metrics/metrics.component';
import { CallConsoleComponent } from './pages/call-console/call-console.component';
import { AgentsComponent } from './pages/agents/agents.component';
import { AgentDetailComponent } from './pages/agent-detail/agent-detail.component';
import { SettingsComponent } from './pages/settings/settings.component';
import { TeamComponent } from './pages/team/team.component';
import { CallPageRouteComponent } from './pages/call-page/call-page-route.component';
import { EchoCallLogsPage, EchoCampaignPage, EchoCampaignsPage, EchoFollowUpsPage, EchoNewCampaignPage, EchoSupplierPage } from './pages/shared-screens/shared-screen-routes';
import { PlaygroundComponent } from './pages/playground/playground.component';

export const routes: Routes = [
  { path: 'login', component: LoginComponent, title: 'Sign in · Echo' },
  {
    path: '',
    component: ShellComponent,
    canActivate: [authGuard],
    children: [
      { path: 'overview', component: OverviewComponent, title: 'Overview · Echo' },
      { path: 'metrics', component: MetricsComponent, title: 'Metrics · Echo' },
      { path: 'console', component: CallConsoleComponent, canActivate: [runGuard], title: 'Call console · Echo' },
      // One call page for every call list (same page as Clarix). Old contact links land on it too.
      { path: 'calls', component: EchoCallLogsPage, title: 'Call logs · Echo' },
      { path: 'calls/:id', component: CallPageRouteComponent, title: 'Call · Echo' },
      { path: 'agents', component: AgentsComponent, canActivate: [adminGuard], title: 'Agents · Echo' },
      { path: 'agents/:key', component: AgentDetailComponent, canActivate: [adminGuard], title: 'Agent · Echo', canDeactivate: [(c: AgentDetailComponent) => c.canLeave()] },
      // Campaigns, New campaign, Campaign and Follow ups: the same screens as Clarix.
      { path: 'campaigns', component: EchoCampaignsPage, title: 'Campaigns · Echo' },
      { path: 'campaigns/new', component: EchoNewCampaignPage, canActivate: [runGuard], title: 'New campaign · Echo' },
      { path: 'campaigns/:id', component: EchoCampaignPage, title: 'Campaign · Echo' },
      { path: 'campaigns/:cid/contacts/:pid', redirectTo: ({ params }) => `/calls/${params['cid']}:${params['pid']}` },
      { path: 'follow-ups', component: EchoFollowUpsPage, title: 'Action needed · Echo' },
      { path: 'suppliers/:phone', component: EchoSupplierPage, title: 'Supplier · Echo' },
      { path: 'team', component: TeamComponent, canActivate: [adminGuard], title: 'Team and access · Echo' },
      { path: 'settings', component: SettingsComponent, canActivate: [adminGuard], title: 'Settings · Echo' },
      { path: 'playground', component: PlaygroundComponent, canActivate: [adminGuard], title: 'Agent playground · Echo' },
      { path: 'docs', component: DocsComponent, title: 'Documentation · Echo' },
      { path: '', redirectTo: 'overview', pathMatch: 'full' },
    ],
  },
  { path: '**', redirectTo: 'overview' },
];
