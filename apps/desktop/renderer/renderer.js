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

const catalogLabels = { verified: 'Verificado', experimental: 'Experimental',
  candidate: 'Pode criar mod', 'needs-adaptation': 'Em análise' };
let discovered;
let loadingCatalog = false;

function normalizeCatalog(value) {
  return value.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function renderCatalog() {
  const used = new Set();
  const records = discovered.map((game) => {
    const matches = entries.filter((entry) => (game.steamId && entry.id === 'steam-' + game.steamId)
      || entry.executable?.path.split(/[\\/]/).pop()?.toLowerCase() === game.executable.toLowerCase());
    const installed = matches.find((entry) => entry.status === 'verified') ?? matches[0];
    for (const match of matches) used.add(match.id);
    return { ...game, status: installed?.status === 'verified' ? 'verified' : game.status, installed };
  });
  for (const game of entries) {
    if (used.has(game.id) || game.status === 'unavailable') continue;
    const candidate = game.status === 'needs-adaptation' && /^Unity \(Mono(?:, legacy)?\)$/.test(game.engine)
      && game.executable?.machine === 'x64';
    records.push({ name: game.name, engine: game.engine, genre: 'Sem classificação', installed: game,
      capabilities: game.compatibility?.capabilities ?? [], details: game.reason,
      status: candidate ? 'candidate' : game.status });
  }
  for (const [filter, field, defaultLabel] of [['catalog-engine', 'engine', 'Todas'], ['catalog-genre', 'genre', 'Todos']]) {
    const control = elements[filter];
    const previous = control.value;
    const values = [...new Set(records.map((game) => game[field]))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    control.replaceChildren(new Option(defaultLabel, ''), ...values.map((value) => new Option(value)));
    if (values.includes(previous)) control.value = previous;
  }
  const query = normalizeCatalog(elements['catalog-search'].value.trim());
  const engine = elements['catalog-engine'].value;
  const genre = elements['catalog-genre'].value;
  const state = elements['catalog-status'].value;
  const visible = records.filter((game) =>
    (!engine || game.engine === engine) && (!genre || game.genre === genre) && (!state || state === game.status)
    && [game.name, game.engine, game.genre, ...game.capabilities].some((text) => normalizeCatalog(text).includes(query)));
  elements['catalog-feedback'].textContent = visible.length ? (visible.length === 1 ? '1 jogo' : visible.length + ' jogos')
    : 'Nenhum jogo corresponde aos filtros.';
  elements['catalog-games'].replaceChildren(...visible.map((game) => {
    const item = node('li', '', 'catalog-card');
    const badge = node('span', catalogLabels[game.status], 'status');
    badge.dataset.state = game.status === 'candidate' ? 'needs-adaptation' : game.status;
    item.append(badge, node('h2', game.name), node('p', game.engine + ' · ' + game.genre), node('p', game.details));
    if (game.capabilities.length) {
      const list = node('ul');
      list.append(...game.capabilities.map((text) => node('li', text)));
      item.append(list);
    }
    if (game.installed) {
      const button = node('button', 'Ver na Biblioteca', 'button');
      button.type = 'button';
      button.addEventListener('click', () => {
        selectedId = game.installed.id;
        elements.search.value = '';
        elements['game-filter'].value = 'all';
        document.querySelector('[data-screen="library"]').click();
        renderList();
        renderDetails();
        elements['selected-title'].setAttribute('tabindex', '-1');
        elements['selected-title'].focus();
      });
      item.append(button);
    } else {
      item.append(node('p', 'Jogo não detectado neste PC.'));
    }
    return item;
  }));
}

document.querySelector('[data-screen="catalog"]').addEventListener('click', async () => {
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
for (const id of ['catalog-search', 'catalog-engine', 'catalog-genre', 'catalog-status'])
  elements[id].addEventListener(id === 'catalog-search' ? 'input' : 'change', () => { if (discovered) renderCatalog(); });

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
  const compatibility = entry.compatibility;
  elements['selected-title'].textContent = entry.name;
  elements['selected-source'].textContent = sourceLabel(entry);
  elements['selected-reason'].textContent = entry.reason;
  status(elements['selected-status'], entry.status);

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
