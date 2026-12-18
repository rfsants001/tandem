const elements = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), (element) => [element.id, element]));
const statusLabels = {
  verified: 'Mod verificado',
  experimental: 'Mod experimental',
  'needs-adaptation': 'Precisa de adaptação',
  unavailable: 'Indisponível',
};
const covers = new Map();
let entries = [];
let selectedId;
let busy = false;
let detailVersion = 0;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function setArt(image, source) {
  if (source) image.src = source;
  else image.removeAttribute('src');
  image.hidden = !source;
}

function status(element, value) {
  element.dataset.state = value;
  element.textContent = statusLabels[value];
}

function sourceLabel(entry) {
  return entry.source === 'steam' ? 'Steam' : 'Pasta manual';
}

function renderFacts(container, facts) {
  container.replaceChildren(...facts.map(([name, value]) => {
    const block = node('div');
    block.append(node('dt', name), node('dd', value));
    return block;
  }));
}

const coverObserver = new IntersectionObserver((items) => {
  for (const { target, isIntersecting } of items) {
    if (!isIntersecting) continue;
    coverObserver.unobserve(target);
    const id = target.dataset.id;
    const pending = covers.get(id) ?? window.tandem.library.art(id, 'cover').catch(() => null);
    covers.set(id, pending);
    void pending.then((source) => {
      if (covers.get(id) === pending && target.isConnected) setArt(target.querySelector('img'), source);
    });
  }
});

function renderList() {
  const query = elements.search.value.trim().toLocaleLowerCase('pt-BR');
  const filter = elements['game-filter'].value;
  const visible = entries.filter((entry) => (filter === 'all' || entry.status === filter)
    && [entry.name, entry.engine, statusLabels[entry.status]]
      .some((text) => text.toLocaleLowerCase('pt-BR').includes(query)));
  const previousSelection = selectedId;
  if (!visible.some(entry => entry.id === selectedId)) selectedId = visible[0]?.id;
  if (previousSelection !== selectedId) renderDetails();
  coverObserver.disconnect();
  const previousFocus = document.activeElement?.dataset.id;
  const selected = [];
  const items = visible.map((entry) => {
    const item = node('li');
    const button = node('button', '', 'game');
    button.type = 'button';
    button.dataset.id = entry.id;
    button.setAttribute('aria-pressed', String(entry.id === selectedId));
    const cover = node('span', entry.name.slice(0, 2).toUpperCase(), 'cover');
    cover.setAttribute('aria-hidden', 'true');
    const image = node('img');
    image.alt = '';
    image.hidden = true;
    cover.append(image);
    const summary = node('span');
    summary.append(node('strong', entry.name), node('small', entry.engine + ' · ' + sourceLabel(entry)));
    const label = node('span', '', 'status');
    status(label, entry.status);
    if (entry.installation) label.textContent = 'Instalação disponível';
    button.append(cover, summary, label);
    button.addEventListener('click', () => {
      selectedId = entry.id;
      for (const row of elements.games.querySelectorAll('.game')) row.setAttribute('aria-pressed', String(row.dataset.id === selectedId));
      renderDetails();
      if (discovered) renderCatalog();
    });
    item.append(button);
    selected.push(button);
    return item;
  });
  elements.games.replaceChildren(...items);
  for (const button of selected) coverObserver.observe(button);
  if (previousFocus) selected.find((button) => button.dataset.id === previousFocus)?.focus();
  elements['game-count'].textContent = visible.length === 1 ? '1 jogo' : `${visible.length} jogos`;
  if ((query || filter !== 'all') && visible.length === 0) {
    const empty = node('li', 'Nenhum jogo corresponde aos filtros.');
    elements.games.append(empty);
  }
}

const catalogFeatures = {
  presence: 'Presença', avatars: 'Avatares', world: 'Interação', progress: 'Progresso', 'host-save': 'Save do host', reconnect: 'Reconexão',
};
const catalogLabels = { observed: 'Observado', experimental: 'Em validação',
  unavailable: 'Sem suporte', unknown: 'Sem evidência' };
let discovered;
let loadingCatalog = false;

function normalizeCatalog(value) {
  return value.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function renderCatalog() {
  const records = discovered.map((game) => {
    const matches = entries.filter((entry) => (game.steamId && entry.id === 'steam-' + game.steamId)
      || entry.executable?.path.split(/[\\/]/).pop()?.toLowerCase() === game.executable.toLowerCase());
    const installed = matches.find((entry) => entry.status === 'verified') ?? matches[0];
    return { ...game, installed };
  });
  const control = elements['catalog-engine'];
  const previous = control.value;
  const engines = [...new Set(records.map(({ engine }) => engine))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  control.replaceChildren(new Option('Todas', ''), ...engines.map((engine) => new Option(engine)));
  if (engines.includes(previous)) control.value = previous;
  const query = normalizeCatalog(elements['catalog-search'].value.trim());
  const engine = elements['catalog-engine'].value;
  const feature = elements['catalog-feature'].value;
  const visible = records.filter((game) =>
    (!engine || game.engine === engine) && (!feature || ['observed', 'experimental'].includes(game.matrix[feature]))
    && [game.name, game.engine, game.genre, ...game.capabilities].some((text) => normalizeCatalog(text).includes(query)));
  elements['catalog-feedback'].textContent = visible.length ? (visible.length === 1 ? '1 jogo' : visible.length + ' jogos')
    : 'Nenhum jogo corresponde aos filtros.';
  const table = elements['catalog-games'];
  const expanded = new Set(Array.from(table.querySelectorAll('details[open]'), item => item.dataset.game));
  const focused = document.activeElement?.closest?.('details[data-game]')?.dataset.game;
  const focusTarget = document.activeElement?.dataset.campaignId ? '[data-campaign-id]' : 'summary';
  table.replaceChildren(...visible.map((game) => {
    const item = node('tr');
    const title = node('th', game.name);
    title.scope = 'row';
    title.append(node('small', game.engine + ' · ' + game.genre));
    const more = node('details');
    more.dataset.game = game.slug;
    more.open = expanded.has(game.slug);
    more.append(node('summary', 'Escopo e origem'), node('p', game.details));
    if (game.capabilities.length) {
      const list = node('ul');
      list.append(...game.capabilities.map((text) => node('li', text)));
      more.append(list);
    }
    if (game.installed?.installation) title.append(node('small', game.installed.installation.summary));
    if (game.installed) {
      const button = node('button', 'Ver na Biblioteca', 'button');
      button.type = 'button';
      button.addEventListener('click', () => {
        selectedId = game.installed.id;
        elements.search.value = '';
        elements['game-filter'].value = 'all';
        showLibraryMode(false);
        renderList();
        renderDetails();
        elements['selected-title'].setAttribute('tabindex', '-1');
        elements['selected-title'].focus();
      });
      more.append(button);
    } else more.append(node('p', 'Jogo não detectado neste PC.'));
    if (!game.installed?.executable && game.steamId && window.tandem?.workflow?.campaignInfo) {
      const draft = node('button', 'Planejar campanha com IA', 'button');
      draft.type = 'button';
      draft.setAttribute('aria-haspopup', 'dialog');
      draft.dataset.campaignId = game.steamId;
      draft.addEventListener('click', () => document.dispatchEvent(new CustomEvent('tandem:campaign-draft', {
        detail: { id: 'catalog-' + game.steamId, name: game.name },
      })));
      more.append(draft);
    }
    title.append(more);
    item.append(title, ...Object.keys(catalogFeatures).map((id) => {
      const value = game.matrix[id] || 'unknown';
      const label = node('span', catalogLabels[value], 'status');
      label.dataset.state = { observed: 'verified', experimental: 'experimental',
        unavailable: 'unavailable', unknown: 'needs-adaptation' }[value];
      const cell = node('td');
      cell.append(label);
      return cell;
    }));
    return item;
  }));
  if (focused) {
    const previousRow = Array.from(table.querySelectorAll('details')).find(item => item.dataset.game === focused);
    (previousRow?.querySelector(focusTarget) ?? previousRow?.querySelector('summary') ?? elements['catalog-search']).focus();
  }
}

function showLibraryMode(compatibility) {
  elements['library-installed-view'].setAttribute('aria-pressed', String(!compatibility));
  elements['library-compatibility-view'].setAttribute('aria-pressed', String(compatibility));
  for (const id of ['installed-list', 'installed-detail', 'add-folder']) elements[id].hidden = compatibility;
  elements['library-compatibility'].hidden = !compatibility;
}
elements['library-installed-view'].addEventListener('click', () => showLibraryMode(false));
document.querySelector('[data-screen="library"]').addEventListener('click', () => showLibraryMode(false));
for (const [id, label] of Object.entries(catalogFeatures)) {
  const header = node('th', label);
  header.scope = 'col';
  elements['catalog-columns'].append(header);
  elements['catalog-feature'].add(new Option(label, id));
}
elements['library-compatibility-view'].addEventListener('click', async () => {
  showLibraryMode(true);
  if (discovered) { renderCatalog(); return; }
  if (loadingCatalog) return;
  loadingCatalog = true;
  elements['catalog-feedback'].textContent = 'Carregando catálogo…';
  try {
    discovered = await window.tandem.library.catalog();
    renderCatalog();
  } catch {
    elements['catalog-feedback'].textContent = 'Não foi possível carregar o catálogo.';
  } finally { loadingCatalog = false; }
});
for (const id of ['catalog-search', 'catalog-engine', 'catalog-feature'])
  elements[id].addEventListener(id === 'catalog-search' ? 'input' : 'change', () => { if (discovered) renderCatalog(); });

const lookup = window.tandem.workflow;
let lookupRevision = 0;
let researchedId;
const lookupMessage = (error) => {
  const message = error instanceof Error ? error.message : '';
  return message.includes('Error: ') ? message.slice(message.lastIndexOf('Error: ') + 7)
    : 'A consulta não pôde ser concluída. Tente novamente.';
};
elements['lookup-form'].addEventListener('submit', async (event) => {
  event.preventDefault();
  const revision = ++lookupRevision;
  const feedback = elements['lookup-feedback'];
  const field = elements['lookup-game'];
  elements['lookup-picker'].hidden = elements['lookup-details'].hidden = true;
  elements['lookup-search'].disabled = true;
  feedback.textContent = 'Pesquisando na Steam…';
  try {
    const results = await lookup.searchCatalogGames(elements['lookup-name'].value.trim());
    if (revision !== lookupRevision) return;
    field.replaceChildren(...results.map(({ name, id }) => new Option(name, id)));
    elements['lookup-picker'].hidden = !results.length;
    feedback.textContent = results.length ? 'Selecione o jogo para consultar as evidências.' : 'Nenhum jogo encontrado na Steam.';
  } catch (error) { feedback.textContent = lookupMessage(error); }
  finally { elements['lookup-search'].disabled = false; }
});
elements['lookup-game'].addEventListener('change', () => {
  ++lookupRevision;
  elements['lookup-details'].hidden = true;
  elements['lookup-feedback'].textContent = 'Selecione Consultar evidências.';
});
elements['lookup-check'].addEventListener('click', async () => {
  const id = elements['lookup-game'].value;
  if (!id) return;
  const revision = ++lookupRevision;
  const button = elements['lookup-check'];
  const feedback = elements['lookup-feedback'];
  button.disabled = true;
  elements['lookup-details'].hidden = true;
  feedback.textContent = 'Conferindo ficha, engine e registros do Tandem…';
  try {
    const game = await lookup.lookupCatalogGame(id);
    if (revision !== lookupRevision) return;
    renderFacts(elements['lookup-facts'], [
      ['Jogo', game.name], ['Engine', game.engines.join(', ') || 'Sem referência pública localizada'],
      ['Co-op nativo na Steam', game.nativeCoop.join(', ') || 'Sem indicação na ficha consultada'],
      ['Remote Play Together', game.remotePlayTogether
        ? 'Indicado na Steam. O host executa o jogo e convida pelo Steam Overlay.'
        : 'Sem indicação na ficha consultada'],
      ['Avaliação', game.assessment],
      ...(game.evidence.length ? [['Registro do Tandem', game.evidence.join(' · ')]] : []),
    ]);
    elements['lookup-sources'].replaceChildren(...game.sources.map(({ label, url }) => {
      const link = node('a', label);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      return link;
    }));
    researchedId = id;
    elements['lookup-advice'].textContent = '';
    elements['lookup-details'].hidden = false;
    feedback.textContent = '';
  } catch (error) { if (revision === lookupRevision) feedback.textContent = lookupMessage(error); }
  finally { button.disabled = false; }
});
elements['lookup-ai'].addEventListener('click', async () => {
  if (!researchedId) return;
  const revision = lookupRevision;
  const button = elements['lookup-ai'];
  const feedback = elements['lookup-advice'];
  button.disabled = true;
  feedback.textContent = 'A IA está avaliando as evidências…';
  try {
    const result = await lookup.adviseCatalogGame(researchedId);
    if (revision === lookupRevision) feedback.textContent = 'Sugestão da IA · ' + result.advice;
  } catch (error) { if (revision === lookupRevision) feedback.textContent = lookupMessage(error); }
  finally { button.disabled = false; }
});

document.addEventListener('tandem:select-library-game', ({ detail }) => {
  if (!entries.some(({ id }) => id === detail)) return;
  selectedId = detail;
  elements.search.value = '';
  elements['game-filter'].value = 'all';
  showLibraryMode(false);
  renderList();
  renderDetails();
});

function renderInstalledMechanics(entry) {
  const panel = elements['installed-mechanics'];
  const record = entry && discovered?.find((game) => entry.id === 'steam-' + game.steamId
    || entry.executable?.path.split(/[\\/]/).pop()?.toLowerCase() === game.executable.toLowerCase());
  panel.hidden = !record;
  if (!record) return;
  renderFacts(elements['installed-mechanics-facts'], Object.entries(catalogFeatures)
    .map(([id, label]) => [label, catalogLabels[record.matrix[id] || 'unknown']]));
}

function renderDetails() {
  const version = ++detailVersion;
  const entry = entries.find(({ id }) => id === selectedId);
  document.documentElement.dataset.selectedGame = entry?.id ?? '';
  document.dispatchEvent(new CustomEvent('tandem:game-selected', { detail: entry }));
  elements.selected.hidden = !entry;
  elements['empty-detail'].hidden = !!entry;
  elements['art-feedback'].textContent = '';
  setArt(elements.banner, null);
  if (!entry) return;
  if (!discovered && !loadingCatalog) {
    loadingCatalog = true;
    void Promise.resolve(window.tandem.library.catalog?.()).then((records) => {
      if (!records) return;
      discovered = records;
      renderInstalledMechanics(entries.find(({ id }) => id === selectedId));
      if (!elements['library-compatibility'].hidden) renderCatalog();
    }).catch(() => {}).finally(() => { loadingCatalog = false; });
  }
  renderInstalledMechanics(entry);
  const compatibility = entry.compatibility;
  elements['selected-title'].textContent = entry.name;
  elements['selected-source'].textContent = sourceLabel(entry);
  elements['selected-reason'].textContent = entry.reason;
  status(elements['selected-status'], entry.status);
  if (entry.installation) elements['selected-status'].textContent = 'Instalação disponível';

  const facts = [
    ['Engine', entry.engineVersion ? entry.engine + ' ' + entry.engineVersion : entry.engine],
    ['Build Steam', entry.buildId || 'Desconhecido'],
    ['Arquitetura', entry.executable?.machine || 'Desconhecida'],
  ];
  if (entry.profile) facts.push(['Runtime', entry.profile.runtime]);
  if (compatibility) facts.push(['Mod testado', compatibility.modVersion], ['Jogadores testados', String(compatibility.testedPlayers)]);
  renderFacts(elements.facts, facts);

  const identity = [];
  if (entry.executable) identity.push(['Executável', entry.executable.path], ['SHA-256', entry.executable.sha256]);
  if (entry.evidence.length) identity.push(['Sinais detectados', entry.evidence.join(', ')]);
  if (compatibility) identity.push(['Prova registrada', compatibility.testedAt + ' · ' + compatibility.method]);
  elements.identity.hidden = identity.length === 0;
  renderFacts(elements['identity-facts'], identity);

  elements.capabilities.hidden = !compatibility;
  elements['capability-list'].replaceChildren(...(compatibility?.capabilities ?? []).map((item) => node('li', item)));
  if (compatibility) elements['mod-source'].href = compatibility.source;
  else elements['mod-source'].removeAttribute('href');
  const issues = entry.profile?.knownIssues ?? [];
  elements['known-issues'].hidden = issues.length === 0;
  elements['issue-list'].replaceChildren(...issues.map((issue) => node('li', issue)));
  void window.tandem.library.art(entry.id, 'banner').then((source) => {
    if (version === detailVersion) setArt(elements.banner, source);
  }).catch(() => {});
}

async function updateLibrary(action, message) {
  if (busy) return;
  busy = true;
  elements.feedback.textContent = message;
  for (const button of [elements.refresh, elements['add-folder'], elements.remove]) button.disabled = true;
  try {
    const updated = await action();
    if (updated) {
      entries = updated;
      covers.clear();
      if (!entries.some(({ id }) => id === selectedId)) selectedId = entries[0]?.id;
      renderList();
      renderDetails();
      if (discovered) renderCatalog();
    }
    elements.feedback.textContent = entries.length ? '' : 'Nenhum jogo encontrado. Você pode adicionar uma pasta manualmente.';
  } catch {
    elements.feedback.textContent = 'Não foi possível atualizar a Biblioteca. Confira o acesso às pastas e tente novamente.';
  } finally {
    busy = false;
    for (const button of [elements.refresh, elements['add-folder'], elements.remove]) button.disabled = false;
  }
}

elements.refresh.addEventListener('click', () => updateLibrary(() => window.tandem.library.list(), 'Atualizando jogos…'));
elements['add-folder'].addEventListener('click', () => updateLibrary(() => window.tandem.library.addFolder(), 'Adicionando pasta…'));
elements.remove.addEventListener('click', () => {
  if (selectedId) void updateLibrary(() => window.tandem.library.remove(selectedId), 'Removendo da Biblioteca…');
});
elements.search.addEventListener('input', renderList);
elements['game-filter'].addEventListener('change', renderList);
elements.artwork.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-art]');
  if (!button || !selectedId || button.disabled) return;
  const id = selectedId;
  const version = detailVersion;
  const kind = button.dataset.art;
  const action = button.dataset.action === 'choose' ? 'chooseArt' : 'resetArt';
  for (const actionButton of elements.artwork.querySelectorAll('button')) actionButton.disabled = true;
  try {
    const source = await window.tandem.library[action](id, kind);
    if (kind === 'cover') {
      covers.set(id, Promise.resolve(source));
      renderList();
    } else if (version === detailVersion) {
      detailVersion++;
      setArt(elements.banner, source);
    }
  } catch {
    if (selectedId === id) elements['art-feedback'].textContent = 'Não foi possível usar a imagem. Escolha um PNG ou JPG de até 8 MB.';
  } finally {
    for (const actionButton of elements.artwork.querySelectorAll('button')) actionButton.disabled = false;
  }
});

if (window.tandem) {
  void window.tandem.info().then(({ version }) => { elements.version.textContent = 'v' + version; }).catch(() => {});
  void updateLibrary(() => window.tandem.library.list(), 'Buscando jogos…');
} else {
  elements.feedback.textContent = 'A Biblioteca está disponível na janela do Tandem.';
  elements.refresh.disabled = true;
  elements['add-folder'].disabled = true;
}
