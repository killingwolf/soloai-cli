/**
 * Browser client view for SoloAI Team Sources & Personal vs Team Conflicts.
 * Embedded in dashboardClient (`src/dashboard/client.ts`).
 */
export const conflictsView = `
let conflictsData = null, conflictsError = false, conflictsLoading = false, conflictsBusy = '';

async function loadConflicts() {
  if (conflictsLoading) return;
  const generation = workspaceGeneration;
  conflictsLoading = true;
  try {
    const data = await json(api('/api/conflicts'));
    if (generation === workspaceGeneration) {
      conflictsData = data;
      conflictsError = false;
    }
  } catch {
    if (generation === workspaceGeneration) conflictsError = true;
  } finally {
    if (generation === workspaceGeneration) {
      conflictsLoading = false;
      if (page === 'conflicts') render();
    }
  }
}

async function resolveConflictAction(key, choice) {
  if (conflictsBusy) return;
  conflictsBusy = key;
  render();
  try {
    const res = await fetch(api('/api/conflicts/resolve'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, choice }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    conflictsData = await res.json();
    conflictsError = false;
  } catch {
    conflictsError = true;
  } finally {
    conflictsBusy = '';
    render();
  }
}

async function resetConflictAction(key) {
  if (conflictsBusy) return;
  conflictsBusy = key || '__all__';
  render();
  try {
    const res = await fetch(api('/api/conflicts/reset'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(key ? { key } : { all: true }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    conflictsData = await res.json();
    conflictsError = false;
  } catch {
    conflictsError = true;
  } finally {
    conflictsBusy = '';
    render();
  }
}

async function setConflictPolicyAction(policy) {
  if (conflictsBusy) return;
  conflictsBusy = '__policy__';
  render();
  try {
    const res = await fetch(api('/api/conflicts/policy'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    conflictsData = await res.json();
    conflictsError = false;
  } catch {
    conflictsError = true;
  } finally {
    conflictsBusy = '';
    render();
  }
}

function conflictsPage() {
  if (!conflictsData && !conflictsLoading && !conflictsError) loadConflicts();
  if (conflictsError && !conflictsData) {
    return '<section class="panel"><div class="panelhead"><h2>' + label('Team & Conflicts') + '</h2></div><p class="empty">' + label('Failed to load conflict state.') + ' <button class="link" data-retry="conflicts">' + label('Retry') + '</button></p></section>';
  }
  if (!conflictsData) {
    return '<section class="panel"><div class="panelhead"><h2>' + label('Team & Conflicts') + '</h2></div><p class="empty">' + label('Loading…') + '</p></section>';
  }

  const d = conflictsData;
  const policy = d.policy || 'ask';
  const pending = d.pending || [];
  const resolutions = d.resolutions || {};
  const resolvedKeys = Object.keys(resolutions).sort();
  const sources = d.teamSources || [];

  const policyButtons = ['ask', 'personal', 'team'].map(p =>
    '<button class="' + (policy === p ? 'active' : 'link') + '" style="margin-right:8px;padding:6px 12px;border-radius:6px;border:1px solid var(--border);cursor:pointer;' + (policy === p ? 'background:var(--accent);color:#fff;border-color:var(--accent);' : '') + '" data-conflict-policy="' + p + '"' + (conflictsBusy ? ' disabled' : '') + '>' + label(p === 'ask' ? 'Ask (default)' : p === 'personal' ? 'Personal first' : 'Team first') + '</button>'
  ).join('');

  const sourcesHtml = sources.length === 0
    ? '<p class="empty">' + label('No attached TeamAI repositories. Attach one read-only with:') + ' <code>soloai team add &lt;repo-url&gt;</code> ' + label('or') + ' <code>soloai team link-local</code></p>'
    : '<div class="table-scroll"><table><thead><tr><th>' + label('ALIAS') + '</th><th>' + label('KIND') + '</th><th>' + label('ROLE / PROJECTS') + '</th><th>' + label('STATUS') + '</th><th>' + label('PATH') + '</th></tr></thead><tbody>'
      + sources.map(s => '<tr><td data-verbatim><b>' + e(s.name) + '</b></td><td data-verbatim>' + e(s.kind) + ' (read-only)</td><td data-verbatim>' + e([s.role, (s.projects || []).join(',')].filter(Boolean).join(' / ') || '—') + '</td><td>' + (s.enabled === false ? label('Disabled') : label('Enabled')) + '</td><td data-verbatim><small>' + e(s.localPath || s.repo) + '</small></td></tr>').join('')
      + '</tbody></table></div>';

  const pendingHtml = pending.length === 0
    ? '<p class="empty">' + label('No pending Personal vs Team conflicts.') + '</p>'
    : pending.map(item => {
        const disabled = conflictsBusy ? ' disabled' : '';
        return '<div style="border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px;">'
          + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">'
          + '<div><b data-verbatim>' + e(item.key) + '</b> <small>(' + label('Team') + ': <span data-verbatim>' + e(item.teamSource) + '</span> · ' + e(item.reason) + ' · ' + label('Active') + ': ' + e(item.activeChoice) + ')</small></div>'
          + '<div>'
          + '<button class="link" style="margin-right:6px;padding:4px 10px;border:1px solid var(--border);border-radius:6px;" data-resolve-key="' + e(item.key) + '" data-resolve-choice="personal"' + disabled + '>' + label('Use Personal') + '</button>'
          + '<button class="link" style="margin-right:6px;padding:4px 10px;border:1px solid var(--border);border-radius:6px;" data-resolve-key="' + e(item.key) + '" data-resolve-choice="team"' + disabled + '>' + label('Use Team') + '</button>'
          + (item.supportsBoth ? '<button class="link" style="padding:4px 10px;border:1px solid var(--border);border-radius:6px;" data-resolve-key="' + e(item.key) + '" data-resolve-choice="both"' + disabled + '>' + label('Keep Both') + '</button>' : '')
          + '</div></div>'
          + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">'
          + '<div style="background:var(--bg);padding:8px;border-radius:6px;"><small><b>' + label('Personal') + '</b> · <span data-verbatim>' + e(item.personalHash) + '</span></small><pre style="margin:6px 0 0;white-space:pre-wrap;font-size:12px;">' + e(item.personalPreview || item.personalPath) + '</pre></div>'
          + '<div style="background:var(--bg);padding:8px;border-radius:6px;"><small><b>' + label('Team') + ' (' + e(item.teamSource) + ')</b> · <span data-verbatim>' + e(item.teamHash) + '</span></small><pre style="margin:6px 0 0;white-space:pre-wrap;font-size:12px;">' + e(item.teamPreview || item.teamPath) + '</pre></div>'
          + '</div></div>';
      }).join('');

  const resolvedHtml = resolvedKeys.length === 0
    ? '<p class="empty">' + label('No saved conflict resolutions yet.') + '</p>'
    : '<div class="table-scroll"><table><thead><tr><th>' + label('RESOURCE') + '</th><th>' + label('CHOICE') + '</th><th>' + label('TEAM SOURCE') + '</th><th>' + label('DECIDED') + '</th><th>' + label('ACTIONS') + '</th></tr></thead><tbody>'
      + resolvedKeys.map(k => {
          const r = resolutions[k];
          const type = k.split(':')[0];
          const canBoth = ['skill', 'rule', 'agent', 'workflow', 'scorer'].includes(type);
          const disabled = conflictsBusy ? ' disabled' : '';
          return '<tr><td data-verbatim><b>' + e(k) + '</b></td><td>' + e(r.choice) + '</td><td data-verbatim>' + e(r.teamSource) + '</td><td>' + e((r.decidedAt || '').slice(0, 10)) + '</td><td>'
            + '<button class="link" style="margin-right:6px;" data-resolve-key="' + e(k) + '" data-resolve-choice="personal"' + disabled + '>Personal</button>'
            + '<button class="link" style="margin-right:6px;" data-resolve-key="' + e(k) + '" data-resolve-choice="team"' + disabled + '>Team</button>'
            + (canBoth ? '<button class="link" style="margin-right:6px;" data-resolve-key="' + e(k) + '" data-resolve-choice="both"' + disabled + '>Both</button>' : '')
            + '<button class="link" data-reset-key="' + e(k) + '"' + disabled + '>' + label('Reset') + '</button>'
            + '</td></tr>';
        }).join('')
      + '</tbody></table></div>';

  return ''
    + '<section class="panel"><div class="panelhead"><h2>' + label('Conflict Resolution Policy') + '</h2><span class="label">' + label('Personal resources never overwrite company TeamAI repos.') + '</span></div>'
    + '<div style="padding:8px 0;">' + policyButtons + '</div></section>'
    + '<section class="panel"><div class="panelhead"><h2>' + label('Pending Conflicts') + ' <span class="count">' + number(pending.length) + '</span></h2></div>' + pendingHtml + '</section>'
    + '<section class="panel"><div class="panelhead"><h2>' + label('Attached TeamAI Sources') + ' <span class="count">' + number(sources.length) + '</span></h2></div>' + sourcesHtml + '</section>'
    + '<section class="panel"><div class="panelhead"><h2>' + label('Saved Resolutions') + ' <span class="count">' + number(resolvedKeys.length) + '</span></h2>' + (resolvedKeys.length > 0 ? '<button class="link" data-reset-all="1">' + label('Reset all') + '</button>' : '') + '</div>' + resolvedHtml + '</section>';
}
`;
