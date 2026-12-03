import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../services/api.service';
import { AuthService, Group, OrgRole, OrgUser, UserScope } from '../../services/auth.service';
import { IconComponent } from '../../components/icon/icon.component';
import { ConfirmComponent } from '../../components/confirm/confirm.component';

type TeamTab = 'members' | 'roles' | 'groups' | 'audit';

interface RolePresetDef {
  id: string;
  label: string;
  custom?: boolean;
  legacy_role: OrgRole;
  agent_admin?: boolean;
  summary: string;
  default_pii: boolean;
  permissions: Record<string, string[]>;
}

const PERM_SECTIONS: { key: string; label: string; actions: { id: string; label: string }[] }[] = [
  { key: 'overview', label: 'Overview & Metrics', actions: [{ id: 'view', label: 'View dashboards' }, { id: 'edit_stats', label: 'Edit custom stat cards' }] },
  { key: 'metrics', label: 'Speed & Quality Metrics', actions: [{ id: 'view', label: 'View metrics' }, { id: 'quality', label: 'View quality breakdown' }] },
  { key: 'console', label: 'Call Console', actions: [{ id: 'call', label: 'Place test calls' }, { id: 'voice_settings', label: 'Change voice & model' }] },
  { key: 'calls', label: 'Call Logs & Recordings', actions: [
    { id: 'view', label: 'View call summaries' },
    { id: 'recording', label: 'Play audio & transcripts' },
    { id: 'view_pii', label: 'See unmasked phone numbers' },
    { id: 'export', label: 'Export spreadsheets & audio' },
    { id: 'edit_outcome', label: 'Change outcome & send message' },
  ] },
  { key: 'agents', label: 'Agents (Sub-entity access)', actions: [
    { id: 'view', label: 'View agents' },
    { id: 'edit_script', label: 'Edit Prompt, Inputs & Goals' },
    { id: 'edit_integrations', label: 'Edit Enrichment, Converters, Tools & Post-call' },
    { id: 'publish', label: 'Publish draft to live' },
    { id: 'delete', label: 'Archive & delete' },
  ] },
  { key: 'campaigns', label: 'Campaigns', actions: [
    { id: 'view', label: 'View campaigns' },
    { id: 'create', label: 'Create & upload sheets' },
    { id: 'run', label: 'Start, pause & stop' },
    { id: 'download', label: 'Download results' },
    { id: 'delete', label: 'Archive campaigns' },
  ] },
  { key: 'action_needed', label: 'Action Needed Queue', actions: [
    { id: 'view', label: 'View queue' },
    { id: 'resolve', label: 'Mark done, dismiss & fix numbers' },
    { id: 'assign', label: 'Reassign owners' },
  ] },
  { key: 'team', label: 'Team & Access', actions: [
    { id: 'view', label: 'View team' },
    { id: 'invite', label: 'Invite & assign roles' },
    { id: 'manage_roles', label: 'Manage groups & custom roles' },
    { id: 'audit', label: 'View audit log' },
  ] },
  { key: 'settings', label: 'Settings (By area)', actions: [
    { id: 'telephony', label: 'Telephony & caller IDs' },
    { id: 'compliance', label: 'Compliance, PII & guardrails' },
    { id: 'dnc', label: 'Do-Not-Call list' },
    { id: 'billing', label: 'Billing, minutes & numbers' },
  ] },
];

@Component({
  selector: 'app-team',
  standalone: true,
  imports: [FormsModule, IconComponent, ConfirmComponent],
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">Team &amp; Access</h1>
          <p class="tm-sub">Manage teammates, plain-English role permissions, workspace groups, and access changes for <b>{{ orgName() }}</b>.</p>
        </div>
        <div class="seg" role="tablist" aria-label="Team sections">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'members'" [class.on]="tab() === 'members'" (click)="tab.set('members')">
            Members ({{ activeMemberCount() }})
          </button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'roles'" [class.on]="tab() === 'roles'" (click)="tab.set('roles')">
            Roles &amp; Permissions ({{ allRoles().length }})
          </button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'groups'" [class.on]="tab() === 'groups'" (click)="tab.set('groups')">
            Groups &amp; Scope ({{ groups().length }})
          </button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'audit'" [class.on]="tab() === 'audit'" (click)="tab.set('audit')">
            Audit Log
          </button>
        </div>
      </div>

      @if (error()) { <div class="note bad" role="alert">{{ error() }}</div> }
      @if (notice()) {
        <div class="note good tm-notice" role="status">
          <span>{{ notice() }}</span>
          @if (lastInviteLink()) {
            <button type="button" class="btn btn-sm" (click)="copyInviteLink()">Copy invite link</button>
          }
        </div>
      }

      <!-- ── TAB 1: MEMBERS ── -->
      @if (tab() === 'members') {
        <div class="card">
          <div class="card-head tm-head-wrap">
            <div class="card-title"><app-icon name="user" [size]="14"></app-icon> Workspace members</div>
            <div class="tm-toolbar">
              <input class="input tm-search" [ngModel]="searchQ()" (ngModelChange)="searchQ.set($event)" placeholder="Search name or email…" aria-label="Search members" />
              <select class="select tm-filter-sel" [ngModel]="filterRole()" (ngModelChange)="filterRole.set($event)" aria-label="Filter by role">
                <option value="all">All roles</option>
                @for (r of allRoles(); track r.id) { <option [value]="r.id">{{ r.label }}</option> }
              </select>
              <select class="select tm-filter-sel" [ngModel]="filterStatus()" (ngModelChange)="filterStatus.set($event)" aria-label="Filter by status">
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="invited">Invited</option>
              </select>
              <button type="button" class="btn btn-sm btn-primary" (click)="openInviteModal()">
                <app-icon name="plus" [size]="13"></app-icon> Invite teammate
              </button>
            </div>
          </div>

          <div class="health-rows">
            @for (u of filteredUsers(); track u.user_id) {
              <div class="health-row team-row">
                <div class="tm-user-id">
                  <span class="tm-avatar" aria-hidden="true">{{ userInitials(u) }}</span>
                  <div class="tm-user-copy">
                    <div class="tm-name-line">
                      <b>{{ u.display_name || emailPrefix(u.email) }}</b>
                      @if (u.user_id === myUserId()) { <span class="tag ok">You</span> }
                      @if (u.platform_admin) { <span class="tag muted" title="Vanik platform support access">Support access</span> }
                      @else if (u.status === 'invited') { <span class="tag warn">Invited</span> }
                      @else { <span class="tag">Active</span> }
                    </div>
                    <small class="tm-email">{{ u.email }}</small>
                  </div>
                </div>

                <div class="tm-meta-pills">
                  <span class="tag muted" [title]="scopeSummary(u)">{{ scopeSummary(u) }}</span>
                  <span class="tag" [class.ok]="u.view_pii !== false" [class.warn]="u.view_pii === false">
                    {{ u.view_pii === false ? 'Phones masked' : 'Full phones' }}
                  </span>
                </div>

                <div class="team-controls">
                  <select
                    class="select team-role-sel"
                    [attr.aria-label]="'Role for ' + u.email"
                    [disabled]="isSelf(u) || !!u.platform_admin"
                    [title]="isSelf(u) ? 'You cannot change your own role' : u.platform_admin ? 'Platform support access is fixed' : 'Select role preset'"
                    [ngModel]="roleDraft[u.user_id] ?? u.role_preset ?? fallbackPreset(u)"
                    (ngModelChange)="roleDraft[u.user_id] = $event"
                  >
                    @for (r of allRoles(); track r.id) { <option [value]="r.id">{{ r.label }}</option> }
                  </select>

                  @if (roleChanged(u)) {
                    <button type="button" class="btn btn-sm btn-primary" (click)="applyUserAccess(u)" [disabled]="busy()">Save role</button>
                  }

                  @if (!u.platform_admin) {
                    <button type="button" class="btn btn-sm" (click)="openAccessEditor(u)" title="Configure group/agent scope and PII visibility">
                      <app-icon name="sliders" [size]="12"></app-icon> Scope &amp; PII
                    </button>
                  }

                  @if (u.status === 'invited') {
                    <button type="button" class="btn btn-sm" (click)="resendInvite(u)" [disabled]="busy()">Resend</button>
                  }

                  <button
                    type="button"
                    class="btn btn-sm btn-stop"
                    [disabled]="isSelf(u) || !!u.platform_admin || isLastAdmin(u)"
                    [title]="isSelf(u) ? 'You cannot remove yourself' : isLastAdmin(u) ? 'Workspace must keep at least one administrator' : (u.status === 'invited' ? 'Revoke invite' : 'Remove member')"
                    (click)="confirmDelete.set({ kind: 'user', user: u })"
                    aria-label="Remove user"
                  >
                    <app-icon name="trash" [size]="12"></app-icon>
                  </button>
                </div>
              </div>
            } @empty {
              <div class="empty-sub" style="padding: 18px 16px" role="status">No teammates match your filter.</div>
            }
          </div>

          <div class="tm-legend">
            <b>Plain-English guide:</b> Admins cannot accidentally demote or delete themselves. Phone visibility (masking) and group/agent scoping apply on top of a person's role.
          </div>
        </div>
      }

      <!-- ── TAB 2: ROLES & PERMISSIONS ── -->
      @if (tab() === 'roles') {
        <div class="card">
          <div class="card-head tm-head-wrap">
            <div>
              <div class="card-title"><app-icon name="shield" [size]="14"></app-icon> Role presets &amp; sub-entity permissions</div>
              <p class="tm-sub" style="margin-top:2px">Choose clear preset roles or create a custom role controlling Prompt vs. Integrations/Publish, PII visibility, Exports, and Billing separately.</p>
            </div>
            <button type="button" class="btn btn-sm btn-primary" (click)="openRoleBuilder()">
              <app-icon name="plus" [size]="13"></app-icon> Create custom role
            </button>
          </div>
          <div class="card-body">
            <div class="tm-role-grid">
              @for (r of allRoles(); track r.id) {
                <div class="tm-role-card" [class.custom]="r.custom">
                  <div class="tm-role-top">
                    <b>{{ r.label }}</b>
                    <span class="tag" [class.ok]="!r.custom" [class.warn]="!!r.custom">{{ r.custom ? 'Custom' : 'Built-in' }}</span>
                  </div>
                  <p class="tm-role-desc">{{ r.summary }}</p>
                  <div class="tm-role-chips">
                    <span class="tag" [class.ok]="r.default_pii" [class.muted]="!r.default_pii">
                      {{ r.default_pii ? 'Unmasked phones' : 'Masked phones' }}
                    </span>
                    <span class="tag muted">{{ permCount(r) }} permissions</span>
                  </div>
                  <div class="tm-role-foot">
                    <span class="tm-role-users">{{ countUsersWithRole(r.id) }} member{{ countUsersWithRole(r.id) === 1 ? '' : 's' }}</span>
                    <div style="display:flex; gap:6px; margin-left:auto">
                      @if (r.custom) {
                        <button type="button" class="btn btn-sm" (click)="openRoleBuilder(r)">Edit</button>
                        <button type="button" class="btn btn-sm btn-stop" (click)="deleteCustomRole(r)" aria-label="Delete custom role">Delete</button>
                      } @else {
                        <button type="button" class="btn btn-sm" (click)="duplicateAsCustom(r)">Customize copy</button>
                      }
                    </div>
                  </div>
                </div>
              }
            </div>
          </div>
        </div>
      }

      <!-- ── TAB 3: GROUPS & SCOPE ── -->
      @if (tab() === 'groups') {
        <div class="card">
          <div class="card-head tm-head-wrap">
            <div>
              <div class="card-title"><app-icon name="table" [size]="14"></app-icon> Groups &amp; resource scope</div>
              <p class="tm-sub" style="margin-top:2px">Assign members and allowed Agents to each group. When a member's scope is set to "Selected groups", they only see campaigns and calls for their groups.</p>
            </div>
          </div>

          @for (g of groups(); track g.group_id) {
            <div class="group-block">
              <div class="health-row team-row">
                <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; flex:1 1 260px">
                  <input
                    class="input team-in"
                    style="max-width: 240px"
                    aria-label="Group name"
                    [ngModel]="groupDraft[g.group_id] ?? g.name"
                    (ngModelChange)="groupDraft[g.group_id] = $event"
                  />
                  <span class="tag muted">{{ g.member_ids.length }} member{{ g.member_ids.length === 1 ? '' : 's' }}</span>
                  @if (g.agent_keys?.length) {
                    <span class="tag ok">{{ g.agent_keys!.length }} agent{{ g.agent_keys!.length === 1 ? '' : 's' }} linked</span>
                  }
                </div>
                <span style="display: flex; gap: 8px">
                  @if ((groupDraft[g.group_id] ?? g.name) !== g.name) {
                    <button type="button" class="btn btn-sm btn-primary" (click)="renameGroup(g)">Save</button>
                  }
                  <button type="button" class="btn btn-sm btn-stop" (click)="confirmDelete.set({ kind: 'group', group: g })" aria-label="Delete group" title="Delete group">
                    <app-icon name="trash" [size]="12"></app-icon>
                  </button>
                </span>
              </div>

              @if (agents().length) {
                <div class="tm-grp-agents">
                  <small class="tm-k">Allowed agents:</small>
                  @for (ag of agents(); track ag.key) {
                    <label class="tm-agent-chk">
                      <input type="checkbox" [checked]="(g.agent_keys || []).includes(ag.key)" (change)="toggleGroupAgent(g, ag.key, $any($event.target).checked)" />
                      <span>{{ ag.label }}</span>
                    </label>
                  }
                </div>
              }

              <div class="group-members">
                @for (uid of g.member_ids; track uid) {
                  <span class="tag">
                    {{ emailFor(uid) }}
                    <button type="button" class="tag-remove" (click)="removeMember(g, uid)" title="Remove from group" aria-label="Remove from group">&times;</button>
                  </span>
                }
                @if (!g.member_ids.length) {
                  <span class="mono" style="font-size: 12px; color: var(--ds-text-muted)">No members assigned to this group yet.</span>
                }
              </div>

              <div class="health-row team-row" style="padding-top: 0; justify-content: flex-start">
                <select class="select tm-add-user-sel" [(ngModel)]="addMemberDraft[g.group_id]" aria-label="Add a user to group">
                  <option value="">{{ nonMembers(g).length ? 'Select a teammate to add…' : 'All teammates already in group' }}</option>
                  @for (u of nonMembers(g); track u.user_id) {
                    <option [value]="u.user_id">{{ u.display_name ? u.display_name + ' (' + u.email + ')' : u.email }}</option>
                  }
                </select>
                <button
                  type="button"
                  class="btn btn-sm"
                  (click)="addMember(g)"
                  [disabled]="!addMemberDraft[g.group_id] || !nonMembers(g).length"
                >
                  <app-icon name="plus" [size]="12"></app-icon> Add to group
                </button>
              </div>
            </div>
          } @empty {
            <div class="empty-sub" style="padding: 14px 16px" role="status">No groups yet. Create one below to isolate campaigns by business unit or team.</div>
          }

          <div class="health-row team-row" style="margin-top: 4px; justify-content: flex-start; border-top: 1px solid var(--ds-border)">
            <input class="input team-in" style="max-width: 260px" [(ngModel)]="newGroupName" placeholder="e.g. Packaging Ops or East Region" aria-label="New group name" />
            <button type="button" class="btn btn-sm btn-primary" (click)="createGroup()" [disabled]="!newGroupName.trim() || busy()">
              <app-icon name="plus" [size]="12"></app-icon> Create group
            </button>
          </div>
        </div>
      }

      <!-- ── TAB 4: AUDIT LOG ── -->
      @if (tab() === 'audit') {
        <div class="card">
          <div class="card-head">
            <span class="card-title"><app-icon name="book" [size]="14"></app-icon> Access &amp; permission audit log</span>
            <span class="pill">{{ auditLog().length }} events</span>
          </div>
          <div class="health-rows">
            @for (ev of auditLog(); track ev.id) {
              <div class="health-row team-row">
                <div>
                  <b>{{ ev.action }}</b>
                  @if (ev.target) { <span class="tag muted" style="margin-left:8px">{{ ev.target }}</span> }
                </div>
                <span class="mono" style="font-size:12px; color:var(--ds-text-muted)">{{ ev.actor }} · {{ fmtDate(ev.at) }}</span>
              </div>
            } @empty {
              <div class="empty-sub" style="padding:16px">No access changes recorded yet in this session.</div>
            }
          </div>
        </div>
      }
    </div>

    <!-- ── INVITE MODAL (No manual passwords) ── -->
    @if (inviteOpen()) {
      <div class="modal-backdrop" (click)="inviteOpen.set(false)">
        <div class="modal" style="max-width:540px" role="dialog" aria-modal="true" aria-label="Invite teammate" (click)="$event.stopPropagation()">
          <div class="modal-head">
            <div>
              <div class="modal-title">Invite teammate to {{ orgName() }}</div>
              <div class="modal-sub">They receive a personal invite link — no temporary password needed.</div>
            </div>
            <button type="button" class="btn-icon" aria-label="Close" (click)="inviteOpen.set(false)"><app-icon name="close" [size]="16"></app-icon></button>
          </div>
          <div class="modal-body" style="display:grid; gap:12px">
            <div class="tm-two">
              <label class="field">
                <span class="field-label">Full name</span>
                <input class="input" [(ngModel)]="inviteName" placeholder="e.g. Priya Nair" />
              </label>
              <label class="field">
                <span class="field-label">Work email *</span>
                <input class="input" type="email" [(ngModel)]="inviteEmail" placeholder="name@company.com" />
              </label>
            </div>
            <label class="field">
              <span class="field-label">Role preset</span>
              <select class="select" [ngModel]="invitePreset" (ngModelChange)="onPickInvitePreset($event)">
                @for (r of allRoles(); track r.id) { <option [value]="r.id">{{ r.label }}</option> }
              </select>
            </label>
            @if (selectedInviteRole(); as sr) {
              <div class="tm-preview-box">
                <b>What {{ inviteName.trim() || 'this person' }} can do:</b>
                <p>{{ sr.summary }}</p>
              </div>
            }
            <div class="tm-two">
              <label class="field">
                <span class="field-label">Data scope</span>
                <select class="select" [(ngModel)]="inviteScopeType">
                  <option value="all">Entire workspace (all campaigns &amp; agents)</option>
                  <option value="groups">Selected groups only</option>
                  <option value="agents">Selected agents only</option>
                </select>
              </label>
              <label class="field">
                <span class="field-label">Phone numbers (PII)</span>
                <select class="select" [(ngModel)]="inviteViewPii">
                  <option [ngValue]="true">Show full numbers</option>
                  <option [ngValue]="false">Mask phone numbers (••••••1234)</option>
                </select>
              </label>
            </div>
            @if (inviteScopeType === 'groups' && groups().length) {
              <div class="tm-chk-grid">
                @for (g of groups(); track g.group_id) {
                  <label class="tm-agent-chk">
                    <input type="checkbox" [checked]="inviteGroupIds.includes(g.group_id)" (change)="toggleId(inviteGroupIds, g.group_id, $any($event.target).checked)" />
                    <span>{{ g.name }}</span>
                  </label>
                }
              </div>
            }
            @if (inviteScopeType === 'agents' && agents().length) {
              <div class="tm-chk-grid">
                @for (ag of agents(); track ag.key) {
                  <label class="tm-agent-chk">
                    <input type="checkbox" [checked]="inviteAgentKeys.includes(ag.key)" (change)="toggleId(inviteAgentKeys, ag.key, $any($event.target).checked)" />
                    <span>{{ ag.label }}</span>
                  </label>
                }
              </div>
            }
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" (click)="inviteOpen.set(false)">Cancel</button>
            <button type="button" class="btn btn-primary" (click)="submitInvite()" [disabled]="!canSendInvite() || busy()">Send invite</button>
          </div>
        </div>
      </div>
    }

    <!-- ── SCOPE & PII EDITOR MODAL ── -->
    @if (editingUser(); as eu) {
      <div class="modal-backdrop" (click)="editingUser.set(null)">
        <div class="modal" style="max-width:520px" role="dialog" aria-modal="true" aria-label="Edit access scope" (click)="$event.stopPropagation()">
          <div class="modal-head">
            <div>
              <div class="modal-title">Scope &amp; PII access · {{ eu.display_name || eu.email }}</div>
              <div class="modal-sub">Limit which campaigns/agents this person can view and whether phone numbers are masked.</div>
            </div>
            <button type="button" class="btn-icon" aria-label="Close" (click)="editingUser.set(null)"><app-icon name="close" [size]="16"></app-icon></button>
          </div>
          <div class="modal-body" style="display:grid; gap:12px">
            <label class="field">
              <span class="field-label">Role preset</span>
              <select class="select" [(ngModel)]="editPreset">
                @for (r of allRoles(); track r.id) { <option [value]="r.id">{{ r.label }}</option> }
              </select>
            </label>
            <label class="field">
              <span class="field-label">Workspace scope</span>
              <select class="select" [(ngModel)]="editScopeType">
                <option value="all">Entire workspace</option>
                <option value="groups">Selected groups only</option>
                <option value="agents">Selected agents only</option>
              </select>
            </label>
            @if (editScopeType === 'groups') {
              <div class="tm-chk-grid">
                @for (g of groups(); track g.group_id) {
                  <label class="tm-agent-chk">
                    <input type="checkbox" [checked]="editGroupIds.includes(g.group_id)" (change)="toggleId(editGroupIds, g.group_id, $any($event.target).checked)" />
                    <span>{{ g.name }}</span>
                  </label>
                }
              </div>
            }
            @if (editScopeType === 'agents') {
              <div class="tm-chk-grid">
                @for (ag of agents(); track ag.key) {
                  <label class="tm-agent-chk">
                    <input type="checkbox" [checked]="editAgentKeys.includes(ag.key)" (change)="toggleId(editAgentKeys, ag.key, $any($event.target).checked)" />
                    <span>{{ ag.label }}</span>
                  </label>
                }
              </div>
            }
            <label class="tm-pii-row">
              <span class="switch"><input type="checkbox" [(ngModel)]="editViewPii" /><i></i></span>
              <span>
                <b>Allow unmasked phone numbers</b>
                <small>When off, caller numbers display as ••••••1234 in lists, call pages, and exports.</small>
              </span>
            </label>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" (click)="editingUser.set(null)">Cancel</button>
            <button type="button" class="btn btn-primary" (click)="saveAccessEditor()" [disabled]="busy()">Save access</button>
          </div>
        </div>
      </div>
    }

    <!-- ── CUSTOM ROLE BUILDER MODAL ── -->
    @if (roleBuilderOpen()) {
      <div class="modal-backdrop" (click)="roleBuilderOpen.set(false)">
        <div class="modal" style="max-width:740px" role="dialog" aria-modal="true" aria-label="Custom role builder" (click)="$event.stopPropagation()">
          <div class="modal-head">
            <div>
              <div class="modal-title">{{ editingRoleId ? 'Edit custom role' : 'Create custom role' }}</div>
              <div class="modal-sub">Toggle exact entity and sub-entity capabilities for this role.</div>
            </div>
            <button type="button" class="btn-icon" aria-label="Close" (click)="roleBuilderOpen.set(false)"><app-icon name="close" [size]="16"></app-icon></button>
          </div>
          <div class="modal-body" style="display:grid; gap:12px">
            <div class="tm-two">
              <label class="field">
                <span class="field-label">Role name *</span>
                <input class="input" [(ngModel)]="rbLabel" placeholder="e.g. Procurement Lead or QA Reviewer" />
              </label>
              <label class="field">
                <span class="field-label">Default phone visibility</span>
                <select class="select" [(ngModel)]="rbDefaultPii">
                  <option [ngValue]="false">Masked phones by default</option>
                  <option [ngValue]="true">Unmasked phones by default</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span class="field-label">Plain-English summary</span>
              <input class="input" [(ngModel)]="rbSummary" placeholder="Short description teammates will understand" />
            </label>
            <div class="tm-perm-grid">
              @for (sec of permSections; track sec.key) {
                <div class="tm-perm-card">
                  <b>{{ sec.label }}</b>
                  <div class="tm-perm-actions">
                    @for (act of sec.actions; track act.id) {
                      <label class="tm-agent-chk">
                        <input type="checkbox" [checked]="hasRbPerm(sec.key, act.id)" (change)="toggleRbPerm(sec.key, act.id, $any($event.target).checked)" />
                        <span>{{ act.label }}</span>
                      </label>
                    }
                  </div>
                </div>
              }
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" (click)="roleBuilderOpen.set(false)">Cancel</button>
            <button type="button" class="btn btn-primary" (click)="saveRoleBuilder()" [disabled]="!rbLabel.trim() || busy()">Save role</button>
          </div>
        </div>
      </div>
    }

    @if (confirmDelete(); as c) {
      <app-confirm
        [title]="c.kind === 'user' ? 'Remove ' + c.user.email + '?' : 'Delete group ' + c.group.name + '?'"
        [body]="c.kind === 'user' ? 'They will lose access to this workspace immediately.' : 'Group membership and scoped campaign visibility for this group will be removed.'"
        [confirmLabel]="c.kind === 'user' ? 'Remove member' : 'Delete group'"
        [danger]="true"
        (confirm)="confirmRemoval()"
        (cancel)="confirmDelete.set(null)">
      </app-confirm>
    }
  `,
  styles: [`
    .tm-sub { margin: 2px 0 0; font-size: 12.5px; color: var(--ds-text-muted); }
    .tm-notice { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .tm-head-wrap { gap: 10px; flex-wrap: wrap; }
    .tm-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-left: auto; }
    .tm-search { width: 200px; min-height: 32px; font-size: 12.5px; }
    .tm-filter-sel { width: auto; min-width: 128px; min-height: 32px; font-size: 12.5px; padding: 4px 28px 4px 10px; }
    .team-row { flex-wrap: wrap; gap: 8px 12px; }
    .tm-user-id { display: flex; align-items: center; gap: 10px; min-width: 210px; flex: 1 1 230px; }
    .tm-avatar { width: 32px; height: 32px; border-radius: 999px; background: var(--ds-surface-sunken); border: 1px solid var(--ds-border); display: grid; place-items: center; font-size: 11px; font-weight: 700; color: var(--ds-text-muted); flex: none; }
    .tm-user-copy { min-width: 0; display: grid; gap: 1px; }
    .tm-name-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; }
    .tm-email { font-size: 12px; color: var(--ds-text-muted); overflow-wrap: anywhere; }
    .tm-meta-pills { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .team-controls { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; }
    .team-role-sel { width: auto; min-width: 165px; min-height: 32px; font-size: 12.5px; }
    .tm-legend { padding: 10px 16px; border-top: 1px solid var(--ds-border); font-size: 12px; color: var(--ds-text-muted); }
    .tm-role-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
    .tm-role-card { border: 1px solid var(--ds-border); border-radius: 10px; padding: 12px 14px; background: var(--ds-surface-sunken); display: grid; gap: 8px; align-content: start; }
    .tm-role-card.custom { border-color: var(--ds-accent); background: var(--ds-surface); }
    .tm-role-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .tm-role-desc { margin: 0; font-size: 12px; line-height: 1.45; color: var(--ds-text-muted); }
    .tm-role-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .tm-role-foot { display: flex; align-items: center; gap: 8px; padding-top: 4px; border-top: 1px solid var(--ds-border); }
    .tm-role-users { font-size: 12px; color: var(--ds-text-muted); }
    .group-block { border-top: 1px solid var(--ds-border); padding: 10px 0; }
    .group-members { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 16px 8px; }
    .tm-grp-agents { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding: 2px 16px 8px; }
    .tm-k { font-size: 11.5px; font-weight: 600; color: var(--ds-text-muted); }
    .tm-agent-chk { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; cursor: pointer; }
    .tm-agent-chk input { accent-color: var(--ds-accent); }
    .tm-add-user-sel { width: auto; min-width: 220px; max-width: 320px; }
    .tag-remove { border: none; background: none; cursor: pointer; margin: -4px -6px -4px 2px; min-width: 24px; min-height: 24px; display: inline-grid; place-items: center; border-radius: var(--ds-r-sm); color: inherit; font-size: 14px; line-height: 1; }
    .tag-remove:hover { background: var(--ds-hover); }
    .tm-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .tm-preview-box { padding: 10px 12px; border: 1px solid var(--ds-border); border-radius: 8px; background: var(--ds-surface-sunken); font-size: 12.5px; }
    .tm-preview-box p { margin: 4px 0 0; color: var(--ds-text-muted); }
    .tm-chk-grid { display: flex; flex-wrap: wrap; gap: 8px 14px; padding: 8px 10px; border: 1px solid var(--ds-border); border-radius: 8px; background: var(--ds-surface-sunken); }
    .tm-pii-row { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border: 1px solid var(--ds-border); border-radius: 8px; background: var(--ds-surface-sunken); cursor: pointer; }
    .tm-pii-row b { display: block; font-size: 13px; }
    .tm-pii-row small { display: block; font-size: 11.5px; color: var(--ds-text-muted); }
    .tm-perm-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; }
    .tm-perm-card { border: 1px solid var(--ds-border); border-radius: 8px; padding: 10px 12px; background: var(--ds-surface-sunken); display: grid; gap: 6px; align-content: start; font-size: 12.5px; }
    .tm-perm-actions { display: grid; gap: 5px; }
    @media (max-width: 720px) {
      .tm-two { grid-template-columns: 1fr; }
      .tm-toolbar { width: 100%; margin-left: 0; }
      .tm-search { width: 100%; }
      .tm-add-user-sel { min-width: 0; width: 100%; }
    }
  `],
})
export class TeamComponent implements OnInit {
  @HostListener('document:keydown.escape')
  onEsc(): void {
    if (this.confirmDelete()) return;
    if (this.roleBuilderOpen()) { this.roleBuilderOpen.set(false); return; }
    if (this.editingUser()) { this.editingUser.set(null); return; }
    if (this.inviteOpen()) this.inviteOpen.set(false);
  }

  private api = inject(ApiService);
  private auth = inject(AuthService);

  permSections = PERM_SECTIONS;
  tab = signal<TeamTab>('members');
  orgId = computed(() => this.auth.currentOrgId());
  orgName = computed(() => this.auth.currentMembership()?.org_name || 'your workspace');
  myUserId = computed(() => this.auth.me()?.user_id || '');
  isPlatformAdmin = computed(() => !!this.auth.me()?.platform_admin);

  users = signal<OrgUser[]>([]);
  groups = signal<Group[]>([]);
  presets = signal<RolePresetDef[]>([]);
  customRoles = signal<RolePresetDef[]>([]);
  agents = signal<{ key: string; label: string }[]>([]);
  auditLog = signal<{ id: string; at: string; actor: string; action: string; target?: string }[]>([]);

  allRoles = computed<RolePresetDef[]>(() => [...this.presets(), ...this.customRoles()]);
  activeMemberCount = computed(() => this.users().filter((u) => !u.platform_admin).length);

  searchQ = signal('');
  filterRole = signal('all');
  filterStatus = signal('all');
  filteredUsers = computed(() => {
    const q = this.searchQ().trim().toLowerCase();
    const fr = this.filterRole();
    const fs = this.filterStatus();
    return this.users().filter((u) => {
      const preset = u.role_preset || this.fallbackPreset(u);
      const status = u.status || 'active';
      if (fr !== 'all' && preset !== fr) return false;
      if (fs !== 'all' && status !== fs) return false;
      if (q && !`${u.email} ${u.display_name || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  });

  error = signal('');
  notice = signal('');
  lastInviteLink = signal('');
  busy = signal(false);
  confirmDelete = signal<{ kind: 'user'; user: OrgUser } | { kind: 'group'; group: Group } | null>(null);

  // Member edits
  roleDraft: Record<string, string | undefined> = {};
  newGroupName = '';
  groupDraft: Record<string, string | undefined> = {};
  addMemberDraft: Record<string, string | undefined> = {};

  // Invite modal state
  inviteOpen = signal(false);
  inviteName = '';
  inviteEmail = '';
  invitePreset = 'campaign_manager';
  inviteScopeType: 'all' | 'groups' | 'agents' = 'all';
  inviteGroupIds: string[] = [];
  inviteAgentKeys: string[] = [];
  inviteViewPii = true;
  selectedInviteRole = computed(() => this.allRoles().find((r) => r.id === this.invitePreset) ?? null);

  // Scope & PII editor modal state
  editingUser = signal<OrgUser | null>(null);
  editPreset = 'campaign_manager';
  editScopeType: 'all' | 'groups' | 'agents' = 'all';
  editGroupIds: string[] = [];
  editAgentKeys: string[] = [];
  editViewPii = true;

  // Custom role builder modal state
  roleBuilderOpen = signal(false);
  editingRoleId: string | null = null;
  rbLabel = '';
  rbSummary = '';
  rbDefaultPii = false;
  rbPerms: Record<string, string[]> = {};

  ngOnInit(): void {
    this.load();
  }

  private async load(): Promise<void> {
    const orgId = this.orgId();
    if (!orgId) return;
    this.error.set('');
    try {
      const data = await this.api.orgRbac(orgId);
      this.presets.set(data.presets || []);
      this.customRoles.set(data.custom_roles || []);
      this.users.set(data.users || []);
      this.groups.set(data.groups || []);
      this.agents.set(data.agents || []);
      this.auditLog.set(data.audit_log || []);
    } catch {
      try {
        const [users, groups] = await Promise.all([this.api.orgUsers(orgId), this.api.orgGroups(orgId)]);
        this.users.set(users);
        this.groups.set(groups);
      } catch (e: any) {
        this.error.set(e.message || 'Could not load team & access settings.');
      }
    }
  }

  fallbackPreset(u: OrgUser): string {
    if (u.platform_admin || u.role === 'org_admin') return 'ops_admin';
    if (u.agent_admin) return 'agent_designer';
    return u.role === 'campaign_manager' ? 'campaign_manager' : 'viewer';
  }

  emailPrefix(email: string): string {
    return String(email || '').split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  userInitials(u: OrgUser): string {
    return (u.display_name || u.email || '?').trim().slice(0, 2).toUpperCase();
  }

  isSelf(u: OrgUser): boolean {
    return !!this.myUserId() && u.user_id === this.myUserId();
  }

  isLastAdmin(u: OrgUser): boolean {
    return u.role === 'org_admin' && this.users().filter((x) => !x.platform_admin && x.role === 'org_admin').length <= 1;
  }

  scopeSummary(u: OrgUser): string {
    if (u.platform_admin || u.role === 'org_admin') return 'Entire workspace';
    const sc = u.scope || { type: 'all' };
    if (sc.type === 'groups') {
      const n = sc.group_ids?.length || 0;
      return n ? `${n} group${n === 1 ? '' : 's'}` : 'Group scoped';
    }
    if (sc.type === 'agents') {
      const n = sc.agent_keys?.length || 0;
      return n ? `${n} agent${n === 1 ? '' : 's'}` : 'Agent scoped';
    }
    return 'Entire workspace';
  }

  roleChanged(u: OrgUser): boolean {
    const cur = u.role_preset || this.fallbackPreset(u);
    const d = this.roleDraft[u.user_id];
    return d !== undefined && d !== cur;
  }

  async applyUserAccess(u: OrgUser): Promise<void> {
    const orgId = this.orgId();
    const role_preset = this.roleDraft[u.user_id];
    if (!orgId || !role_preset) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.updateUserAccess(orgId, u.user_id, { role_preset });
      delete this.roleDraft[u.user_id];
      this.notice.set(`Updated role for ${u.email}.`);
      await this.load();
    } catch (e: any) {
      this.error.set(e.message || 'Could not update role.');
    } finally {
      this.busy.set(false);
    }
  }

  openInviteModal(): void {
    this.inviteName = '';
    this.inviteEmail = '';
    this.invitePreset = 'campaign_manager';
    this.inviteScopeType = 'all';
    this.inviteGroupIds = [];
    this.inviteAgentKeys = [];
    this.inviteViewPii = true;
    this.inviteOpen.set(true);
  }

  onPickInvitePreset(id: string): void {
    this.invitePreset = id;
    const r = this.allRoles().find((x) => x.id === id);
    if (r) this.inviteViewPii = !!r.default_pii;
  }

  canSendInvite(): boolean {
    return /\S+@\S+\.\S+/.test(this.inviteEmail.trim());
  }

  async submitInvite(): Promise<void> {
    const orgId = this.orgId();
    if (!orgId || !this.canSendInvite()) return;
    this.busy.set(true);
    this.error.set('');
    this.lastInviteLink.set('');
    try {
      const scope: UserScope = {
        type: this.inviteScopeType,
        group_ids: this.inviteScopeType === 'groups' ? [...this.inviteGroupIds] : [],
        agent_keys: this.inviteScopeType === 'agents' ? [...this.inviteAgentKeys] : [],
      };
      const res = await this.api.inviteMember(orgId, {
        email: this.inviteEmail.trim(),
        display_name: this.inviteName.trim() || undefined,
        role_preset: this.invitePreset,
        scope,
        view_pii: this.inviteViewPii,
      });
      this.inviteOpen.set(false);
      this.lastInviteLink.set(res.invite_link || '');
      this.notice.set(`Invite created for ${this.inviteEmail.trim()}. Share their invite link or resend anytime.`);
      await this.load();
    } catch (e: any) {
      this.error.set(e.message || 'Could not send invite.');
    } finally {
      this.busy.set(false);
    }
  }

  copyInviteLink(): void {
    const link = this.lastInviteLink();
    if (link && navigator.clipboard) {
      navigator.clipboard.writeText(link).catch(() => undefined);
      this.notice.set('Invite link copied to clipboard.');
    }
  }

  async resendInvite(u: OrgUser): Promise<void> {
    const orgId = this.orgId();
    if (!orgId) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const updated = await this.api.resendOrgInvite(orgId, u.user_id);
      this.lastInviteLink.set(updated.invite_link || '');
      this.notice.set(`Invite refreshed for ${u.email}.`);
      await this.load();
    } catch (e: any) {
      this.error.set(e.message || 'Could not resend invite.');
    } finally {
      this.busy.set(false);
    }
  }

  openAccessEditor(u: OrgUser): void {
    this.editingUser.set(u);
    this.editPreset = u.role_preset || this.fallbackPreset(u);
    this.editScopeType = u.scope?.type || 'all';
    this.editGroupIds = [...(u.scope?.group_ids || [])];
    this.editAgentKeys = [...(u.scope?.agent_keys || [])];
    this.editViewPii = u.view_pii !== false;
  }

  async saveAccessEditor(): Promise<void> {
    const u = this.editingUser();
    const orgId = this.orgId();
    if (!u || !orgId) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.updateUserAccess(orgId, u.user_id, {
        role_preset: this.editPreset,
        scope: {
          type: this.editScopeType,
          group_ids: this.editScopeType === 'groups' ? [...this.editGroupIds] : [],
          agent_keys: this.editScopeType === 'agents' ? [...this.editAgentKeys] : [],
        },
        view_pii: this.editViewPii,
      });
      this.editingUser.set(null);
      this.notice.set(`Updated scope & PII access for ${u.email}.`);
      await this.load();
    } catch (e: any) {
      this.error.set(e.message || 'Could not save access.');
    } finally {
      this.busy.set(false);
    }
  }

  toggleId(arr: string[], id: string, on: boolean): void {
    const i = arr.indexOf(id);
    if (on && i < 0) arr.push(id);
    if (!on && i >= 0) arr.splice(i, 1);
  }

  // Roles & custom role builder
  permCount(r: RolePresetDef): number {
    return Object.values(r.permissions || {}).reduce((s, arr) => s + (Array.isArray(arr) ? arr.length : 0), 0);
  }
  countUsersWithRole(roleId: string): number {
    return this.users().filter((u) => (u.role_preset || this.fallbackPreset(u)) === roleId).length;
  }
  openRoleBuilder(existing?: RolePresetDef): void {
    this.editingRoleId = existing?.custom ? existing.id : null;
    this.rbLabel = existing?.custom ? existing.label : '';
    this.rbSummary = existing?.custom ? existing.summary : '';
    this.rbDefaultPii = existing ? !!existing.default_pii : false;
    this.rbPerms = structuredClone(existing?.permissions || { overview: ['view'], campaigns: ['view'], calls: ['view'], action_needed: ['view'] });
    this.roleBuilderOpen.set(true);
  }
  duplicateAsCustom(r: RolePresetDef): void {
    this.editingRoleId = null;
    this.rbLabel = `${r.label} (Custom)`;
    this.rbSummary = r.summary;
    this.rbDefaultPii = r.default_pii;
    this.rbPerms = structuredClone(r.permissions || {});
    this.roleBuilderOpen.set(true);
  }
  hasRbPerm(section: string, action: string): boolean {
    return Array.isArray(this.rbPerms[section]) && this.rbPerms[section].includes(action);
  }
  toggleRbPerm(section: string, action: string, on: boolean): void {
    const arr = [...(this.rbPerms[section] || [])];
    const i = arr.indexOf(action);
    if (on && i < 0) arr.push(action);
    if (!on && i >= 0) arr.splice(i, 1);
    this.rbPerms[section] = arr;
  }
  async saveRoleBuilder(): Promise<void> {
    const orgId = this.orgId();
    if (!orgId || !this.rbLabel.trim()) return;
    this.busy.set(true);
    this.error.set('');
    const legacyRole: OrgRole = (this.rbPerms['team']?.includes('manage_roles') || this.rbPerms['settings']?.includes('compliance'))
      ? 'org_admin'
      : (this.rbPerms['campaigns']?.includes('run') || this.rbPerms['action_needed']?.includes('resolve') || this.rbPerms['agents']?.includes('edit_script'))
        ? 'campaign_manager'
        : 'user';
    const payload = {
      label: this.rbLabel.trim(),
      summary: this.rbSummary.trim() || 'Custom role permissions',
      default_pii: this.rbDefaultPii,
      legacy_role: legacyRole,
      permissions: this.rbPerms,
    };
    try {
      if (this.editingRoleId) await this.api.updateCustomRole(orgId, this.editingRoleId, payload);
      else await this.api.createCustomRole(orgId, payload);
      this.roleBuilderOpen.set(false);
      this.notice.set(`Saved custom role "${payload.label}".`);
      await this.load();
    } catch (e: any) {
      this.error.set(e.message || 'Could not save role.');
    } finally {
      this.busy.set(false);
    }
  }
  async deleteCustomRole(r: RolePresetDef): Promise<void> {
    const orgId = this.orgId();
    if (!orgId || !r.custom) return;
    this.busy.set(true);
    try {
      await this.api.deleteCustomRole(orgId, r.id);
      this.notice.set(`Deleted custom role "${r.label}".`);
      await this.load();
    } catch (e: any) {
      this.error.set(e.message || 'Could not delete custom role.');
    } finally {
      this.busy.set(false);
    }
  }

  async confirmRemoval(): Promise<void> {
    const c = this.confirmDelete();
    this.confirmDelete.set(null);
    if (!c) return;
    if (c.kind === 'user') await this.removeUser(c.user);
    else await this.deleteGroup(c.group);
  }
  async removeUser(u: OrgUser): Promise<void> {
    const orgId = this.orgId();
    if (!orgId) return;
    try {
      await this.api.removeOrgUser(orgId, u.user_id);
      this.notice.set(`Removed ${u.email}.`);
      await this.load();
    } catch (e: any) { this.error.set(e.message || 'Could not remove user'); }
  }

  // Groups
  emailFor(userId: string): string { return this.users().find((u) => u.user_id === userId)?.email || userId; }
  nonMembers(g: Group): OrgUser[] { return this.users().filter((u) => !g.member_ids.includes(u.user_id)); }
  async createGroup(): Promise<void> {
    const orgId = this.orgId();
    if (!orgId || !this.newGroupName.trim()) return;
    this.busy.set(true);
    try {
      await this.api.createOrgGroup(orgId, this.newGroupName.trim());
      this.newGroupName = '';
      await this.load();
    } catch (e: any) { this.error.set(e.message || 'Could not create group'); }
    finally { this.busy.set(false); }
  }
  async renameGroup(g: Group): Promise<void> {
    const orgId = this.orgId();
    const name = (this.groupDraft[g.group_id] ?? g.name).trim();
    if (!orgId || !name) return;
    try {
      await this.api.renameOrgGroup(orgId, g.group_id, name);
      delete this.groupDraft[g.group_id];
      await this.load();
    } catch (e: any) { this.error.set(e.message || 'Could not rename group'); }
  }
  async toggleGroupAgent(g: Group, agentKey: string, on: boolean): Promise<void> {
    const orgId = this.orgId();
    if (!orgId) return;
    const keys = [...(g.agent_keys || [])];
    this.toggleId(keys, agentKey, on);
    try {
      await this.api.renameOrgGroup(orgId, g.group_id, g.name, { agent_keys: keys });
      await this.load();
    } catch (e: any) { this.error.set(e.message || 'Could not update group agents'); }
  }
  async deleteGroup(g: Group): Promise<void> {
    const orgId = this.orgId();
    if (!orgId) return;
    try { await this.api.deleteOrgGroup(orgId, g.group_id); await this.load(); }
    catch (e: any) { this.error.set(e.message || 'Could not delete group'); }
  }
  async addMember(g: Group): Promise<void> {
    const orgId = this.orgId();
    const userId = this.addMemberDraft[g.group_id];
    if (!orgId || !userId) return;
    try {
      await this.api.addGroupMember(orgId, g.group_id, userId);
      delete this.addMemberDraft[g.group_id];
      await this.load();
    } catch (e: any) { this.error.set(e.message || 'Could not add member'); }
  }
  async removeMember(g: Group, userId: string): Promise<void> {
    const orgId = this.orgId();
    if (!orgId) return;
    try { await this.api.removeGroupMember(orgId, g.group_id, userId); await this.load(); }
    catch (e: any) { this.error.set(e.message || 'Could not remove member'); }
  }

  fmtDate(iso?: string | null): string {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  }
}
