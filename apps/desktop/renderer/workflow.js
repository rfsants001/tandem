(() => {
  const api = window.tandem?.workflow;
  if (!api) return;
  const at = (id) => document.getElementById(id);
  const osTheme = matchMedia('(prefers-color-scheme: dark)');
  const screens = [...document.querySelectorAll('[data-screen]')];
  const categories = [...document.querySelectorAll('[data-setting]')];
  const modeNames = { lan: 'Rede local', zerotier: 'ZeroTier', tailscale: 'Tailscale' };
  let currentCategory = 'setup';
  let saved;

  function displayError(error) {
    const message = error instanceof Error ? error.message : '';
    const boundary = message.lastIndexOf('Error: ');
    const result = boundary >= 0 ? message.slice(boundary + 7) : message;
    // Native errors can contain file paths that should never be shown in the app.
    return /^[A-Z]{2,}:|[A-Z]:[\\/]|[\\/](?:home|mnt|Users)[\\/]/i.test(result) || !result
      ? 'A operação falhou. Confira a cópia, o pacote e a pasta de dados.' : result;
  }

  function on(id, handler, errorId = 'install-status') {
    const button = at(id);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await handler(); }
      catch (error) { at(errorId).textContent = displayError(error); }
      finally { button.disabled = false; }
    });
  }

  function displayModels(models) {
    const field = at('local-ai-model');
    const chosen = field.value;
    field.replaceChildren(...(models.length ? models.map((name) => new Option(name, name)) : [new Option('Nenhum modelo detectado', '')]));
    if (models.includes(chosen)) field.value = chosen;
    field.disabled = models.length === 0;
  }

  async function detectAi() {
    const result = await api.detectAi();
    displayModels(result.models);
    at('ai-status').textContent = !result.available ? 'Ollama local indisponível.'
      : result.models.length ? 'Ollama conectado.' : 'Ollama conectado. Instale um modelo para continuar.';
    return result;
  }
  on('detect-ai', detectAi, 'ai-status');
  function renderAiControls() {
    const provider = at('setting-provider').value;
    const apiMode = provider.endsWith('-api');
    const account = provider.endsWith('-account');
    at('provider-key').value = '';
    at('provider-status').textContent = '';
    at('provider-credentials').hidden = !apiMode && !account;
    at('provider-key-field').hidden = !apiMode;
    at('provider-forget').hidden = !apiMode;
    at('provider-login-help').hidden = !account;
    at('provider-login-help').textContent = provider === 'codex-account'
      ? 'Entre no CLI oficial do Codex com a sua assinatura e volte aqui para verificar.'
      : 'Entre no CLI oficial do Claude Code com a sua assinatura e volte aqui para verificar.';
  }
  at('setting-provider').addEventListener('change', renderAiControls);
  on('provider-test', async () => {
    const provider = at('setting-provider').value;
    const key = at('provider-key').value.trim() || undefined;
    at('provider-key').value = '';
    const result = await api.testAiProvider(provider, key);
    if (at('setting-provider').value !== provider) return;
    const messages = {
      ready: result.models.length ? 'Conexão confirmada. Modelos disponíveis: ' + result.models.length : 'Assinatura detectada no CLI.',
      login: 'Entre com sua assinatura no CLI oficial e tente novamente.',
      missing: 'O executável oficial precisa estar disponível no PATH.',
      'key-required': 'Informe sua chave da API para testar a conexão.',
    };
    at('provider-status').textContent = messages[result.status];
  }, 'provider-status');
  on('provider-forget', async () => {
    const provider = at('setting-provider').value;
    await api.removeAiKey(provider);
    if (at('setting-provider').value === provider) at('provider-status').textContent = 'Chave removida deste PC.';
  }, 'provider-status');
  on('find-local-ai', async () => {
    const result = await detectAi();
    if (result.models.length) {
      at('setting-provider').value = 'ollama';
      await savePreferences();
      renderAiControls();
    }
    at('setup-ai-status').textContent = result.models.length
      ? 'Ollama configurado. Escolha o modelo em Inteligência artificial.'
      : 'Nenhum modelo local disponível. Confira o Ollama ou configure outro provedor.';
  }, 'setup-ai-status');

  on('draft-pilot', async () => {
    const id = document.documentElement.dataset.selectedGame;
    if (!id) throw new Error('Selecione o jogo na Biblioteca.');
    const model = at('local-ai-model').value || (await detectAi()).models[0];
    if (!model) throw new Error('Configure um modelo no Ollama.');
    at('draft-result').hidden = true;
    at('draft-progress').hidden = false;
    at('draft-status').textContent = 'Verificando pacote e preparando o roteiro de teste…';
    try {
      const draft = await api.draftPilot(id, model);
      at('draft-result').textContent = [
        draft.title, 'Anfitrião: ' + draft.hostInstructions, 'Convidado: ' + draft.clientInstructions,
        ...draft.acceptanceChecks.map((check) => '- ' + check),
        'Arquivos a revisar: ' + draft.files,
      ].join(String.fromCharCode(10));
      at('draft-result').hidden = false;
      at('draft-status').textContent = 'Roteiro pronto para revisão. Use o pacote verificado do piloto.';
    } finally {
      at('draft-progress').hidden = true;
    }
  }, 'draft-status');
  function packageTarget() {
    const id = document.documentElement.dataset.selectedGame;
    if (!id) throw new Error('Selecione o jogo na Biblioteca.');
    return id;
  }

  function showInstallPlan(plan) {
    at('review-title').textContent = plan.slug + ' · ' + plan.version;
    at('review-files').replaceChildren(...plan.changes.map((change) => {
      const item = document.createElement('li');
      item.textContent = change.path + (change.before ? ' · backup e substituição' : ' · novo arquivo');
      return item;
    }));
    at('install-status').textContent = plan.changes.length + ' arquivos a alterar.';
    at('review-package').hidden = false;
  }

  on('plan-package', async () => {
    at('review-package').hidden = true;
    const plan = await api.plan(packageTarget());
    if (plan) showInstallPlan(plan);
  });
  api.onVariantProgress((stage) => { at('draft-status').textContent = stage + '…'; });
  on('create-variant', async () => {
    const id = document.documentElement.dataset.selectedGame;
    const prompt = at('variant-request').value.trim();
    if (!id || !prompt) throw new Error('Selecione o jogo e descreva as regras da variante.');
    const model = at('local-ai-model').value || (await detectAi()).models[0];
    if (!model) throw new Error('Configure um modelo no Ollama.');
    at('review-package').hidden = true;
    at('draft-result').hidden = true;
    at('draft-progress').hidden = false;
    try {
      const variant = await api.createVariant(id, model, prompt);
      at('draft-result').textContent = variant.preview;
      at('draft-result').hidden = false;
      at('draft-status').textContent = 'Variante pronta. Revise os arquivos antes de aplicar.';
      showInstallPlan(variant.plan);
    } finally {
      at('draft-progress').hidden = true;
    }
  }, 'draft-status');
  on('apply-package', async () => {
    if (!await api.apply()) return;
    at('review-package').hidden = true;
    at('install-status').textContent = 'Pacote aplicado.';
  });
  on('restore-package', async () => {
    at('review-package').hidden = true;
    const result = await api.restore(packageTarget());
    if (result) at('install-status').textContent = result.conflicts.length
      ? 'Arquivos alterados foram preservados: ' + result.conflicts.join(', ') : 'Arquivos gerenciados restaurados.';
  });

  const zeroTierMessages = {
    'not-joined': 'ZeroTier está em execução. Ingresse em uma rede pelo cliente ZeroTier.',
    'access-denied': 'Autorize este dispositivo na rede ZeroTier e atualize a lista.',
    'port-error': 'O ZeroTier informou uma falha no adaptador virtual. Confira o cliente e o guia em Rede e VPN.',
    'no-ipv4': 'ZeroTier está em execução, mas o Windows ainda não tem um IPv4 ativo nessa rede.',
  };
  const routeValue = (route) => route.mode + '|' + route.address;
  let routeOptions = '';
  let preparing = false;
  let checkingRoute = false;
  let currentNetwork;

  function renderRouteStatus() {
    if (!currentNetwork) return;
    const field = at('session-route');
    const mode = field.value.split('|')[0];
    const status = mode ? modeNames[mode] + ' disponível.' : currentNetwork.available.length
      ? 'Selecione uma interface com IPv4 ativo.' : 'Nenhuma interface tem um IPv4 disponível.';
    at('route-status').textContent = [status, zeroTierMessages[currentNetwork.zeroTierIssue]].filter(Boolean).join(' ');
    field.disabled = currentNetwork.available.length === 0;
    at('prepare-session').disabled = preparing || !field.value;
  }

  async function loadRoutes(refresh = false) {
    if (checkingRoute) return;
    checkingRoute = true;
    try {
      const network = await api.routes(refresh);
      const field = at('session-route');
      if (field.matches(':open')) return;
      currentNetwork = network;
      const chosen = field.value;
      const { available } = network;
      const fingerprint = JSON.stringify(available);
      if (routeOptions !== fingerprint) {
        routeOptions = fingerprint;
        const empty = new Option(available.length ? 'Selecione a interface' : 'Nenhuma interface com IPv4', '');
        empty.disabled = true;
        const options = available.map((route) =>
          new Option(modeNames[route.mode] + ' · ' + route.name + ' · ' + route.address, routeValue(route)));
        field.replaceChildren(empty, ...options);
        const stillAvailable = available.some((route) => routeValue(route) === chosen);
        const preferred = available.find((route) => route.mode === network.mode);
        field.value = stillAvailable ? chosen : !chosen && preferred ? routeValue(preferred) : '';
        if (chosen && !stillAvailable) {
          at('session-result').hidden = true;
          at('session-status').textContent = 'A interface selecionada foi perdida. Escolha uma interface para preparar a conexão.';
        }
      }
      renderRouteStatus();
    } finally {
      checkingRoute = false;
    }
  }

  on('refresh-routes', () => loadRoutes(true), 'session-status');
  setInterval(() => {
    if (at('screen-play').hidden || preparing) return;
    void loadRoutes().catch(() => { at('route-status').textContent = 'Não foi possível verificar as interfaces.'; });
  }, 5000);
  at('session-role').addEventListener('change', () => {
    at('peer-field').hidden = at('session-role').value === 'host';
    at('session-result').hidden = true;
  });
  at('session-route').addEventListener('change', () => {
    at('session-result').hidden = true;
    at('session-status').textContent = '';
    renderRouteStatus();
  });
  at('session-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const selected = at('session-route').value;
    if (!selected || preparing) return;
    const [mode, local] = selected.split('|');
    const role = at('session-role').value === 'host' ? 'host' : 'client';
    at('session-result').hidden = true;
    preparing = true;
    renderRouteStatus();
    try {
      const result = await api.sessionPlan({
        role, local, mode,
        remote: at('session-peer').value.trim(),
        gameId: packageTarget(),
      });
      if (!result || at('session-route').value !== selected || at('session-role').value !== (role === 'host' ? 'host' : 'join')) return;
      at('session-address').value = result.address;
      at('session-argument').value = result.argument;
      at('session-instruction').textContent = at('session-role').value === 'host'
        ? 'Compartilhe o IPv4 apenas na rede escolhida. Em TCP direto, o mod pode escutar em outras interfaces; confira o firewall e use um save descartável.'
        : 'Abra o jogo pelo Tandem para entrar pelo IPv4 do anfitrião.';
      at('session-status').textContent = 'Parâmetros preparados. A conexão ainda precisa ser confirmada pelo mod.';
      at('session-result').hidden = false;
    } catch (error) {
      at('session-status').textContent = displayError(error);
    } finally {
      preparing = false;
      renderRouteStatus();
    }
  });

  on('enroll-profile', async () => {
    if (await api.enrollSaveProfile()) at('session-status').textContent = 'Perfil descartável cadastrado.';
  }, 'session-status');
  async function showSession() {
    const status = await api.sessionStatus();
    at('active-session').hidden = status.state === 'idle';
    const messages = {
      idle: '', waiting: 'Aguardando confirmação do mod.',
      stale: 'O mod parou de atualizar. Confira o jogo.',
      'route-lost': 'A rota da sessão foi perdida.', closed: 'Jogo fechado. Sessão encerrada.',
      left: 'O mod confirmou a saída da sessão.', hosting: 'Você está hospedando. Aguardando participantes.',
      connected: 'Sessão confirmada. ' + status.count + ' participantes.',
    };
    at('runtime-session-status').textContent = messages[status.state];
    at('leave-session').hidden = status.state === 'closed';
    const players = status.players || [];
    at('session-players').hidden = players.length === 0;
    at('session-players').replaceChildren(...players.map(({ name, slot }) => {
      const item = document.createElement('li');
      item.textContent = name + (slot === 0 ? ' · Anfitrião' : '');
      return item;
    }));
  }
  let checkingSession = false;
  setInterval(async () => {
    if (checkingSession || at('screen-play').hidden) return;
    checkingSession = true;
    try { await showSession(); }
    catch { at('runtime-session-status').textContent = 'Não foi possível consultar a sessão.'; }
    finally { checkingSession = false; }
  }, 2500);

  on('launch-session', async () => {
    if (!await api.launchSession()) return;
    at('session-result').hidden = true;
    at('session-status').textContent = '';
    await showSession();
  }, 'session-status');
  on('leave-session', async () => {
    if (await api.leaveSession()) at('runtime-session-status').textContent = 'Aguardando o jogo fechar.';
  }, 'runtime-session-status');

  async function showDiagnostic() {
    at('diagnostic-text').textContent = await api.diagnostic() || 'Nenhum evento registrado.';
  }
  on('refresh-diagnostic', showDiagnostic, 'diagnostic-status');
  on('runtime-diagnostic', async () => {
    const summary = await api.runtimeDiagnostic(packageTarget());
    if (summary) at('diagnostic-text').textContent = summary;
  }, 'diagnostic-status');
  on('copy-diagnostic', async () => {
    await api.copyDiagnostic();
    at('diagnostic-status').textContent = 'Diagnóstico copiado.';
  }, 'diagnostic-status');

  function applyTheme() {
    if (saved) document.documentElement.dataset.theme = saved.theme === 'system' ? osTheme.matches ? 'dark' : 'light' : saved.theme;
  }
  osTheme.addEventListener('change', applyTheme);

  async function savePreferences() {
    saved = await api.savePreferences({
      mode: at('setting-mode').value, theme: at('setting-theme').value, ai: at('setting-provider').value,
    });
    applyTheme();
  }
  for (const id of ['setting-mode', 'setting-theme', 'setting-provider']) {
    at(id).addEventListener('change', () => {
      void savePreferences().catch((error) => { at('settings-status').textContent = displayError(error); });
    });
  }
  void api.initialSetup().then(({ preferences, automatic, models }) => {
    saved = preferences;
    at('setting-mode').value = saved.mode;
    at('setting-theme').value = saved.theme;
    at('setting-provider').value = saved.ai;
    if (automatic) {
      displayModels(models);
      at('setup-ai-status').textContent = models.length ? 'Ollama configurado automaticamente.' : 'Nenhum modelo do Ollama detectado.';
    }
    renderAiControls();
    applyTheme();
  }).catch(() => { at('settings-status').textContent = 'Não foi possível preparar as preferências iniciais.'; });
  void window.tandem.info().then(({ version }) => { at('about-version').textContent = 'Versão ' + version; });
  on('detect-settings', async () => {
    const network = await api.routes(true);
    const routes = network.available.filter(({ mode }) => mode === network.mode);
    at('settings-network-status').textContent = routes.length
      ? routes.map(({ name, address }) => name + ' · ' + address).join(', ')
      : (network.mode === 'zerotier' && zeroTierMessages[network.zeroTierIssue])
        || 'Nenhum IPv4 encontrado para a rede selecionada.';
  }, 'settings-network-status');
  on('auto-setup', async () => {
    const network = await api.routes(true);
    const modes = [...new Set(network.available.flatMap(({ mode }) => mode === 'lan' ? [] : [mode]))];
    if (modes.length === 1) {
      at('setting-mode').value = modes[0];
      await savePreferences();
    }
    at('setup-status').textContent = modes.length === 1 ? modeNames[modes[0]] + ' configurado no Tandem.'
      : modes.length ? 'ZeroTier e Tailscale detectados. Selecione qual rede usar.'
        : zeroTierMessages[network.zeroTierIssue] ?? 'Nenhum adaptador de VPN com IPv4 foi encontrado. Use os guias abaixo.';
  }, 'setup-status');

  function showCategory() {
    const query = at('settings-search').value.trim().toLowerCase();
    for (const item of categories) {
      const section = at('setting-' + item.dataset.setting);
      section.hidden = query ? !section.textContent.toLowerCase().includes(query) : item.dataset.setting !== currentCategory;
      item.setAttribute('aria-pressed', String(!query && !section.hidden));
    }
  }
  at('settings-search').addEventListener('input', showCategory);
  for (const item of [...categories, ...document.querySelectorAll('[data-open-setting]')]) item.addEventListener('click', () => {
    currentCategory = item.dataset.setting ?? item.dataset.openSetting;
    at('settings-search').value = '';
    showCategory();
  });
  for (const item of screens) item.addEventListener('click', () => {
    for (const tab of screens) {
      at('screen-' + tab.dataset.screen).hidden = tab !== item;
      tab.setAttribute('aria-pressed', String(tab === item));
    }
    if (item.dataset.screen === 'play') void loadRoutes().catch(() => { at('route-status').textContent = 'Não foi possível detectar a rede.'; });
    if (item.dataset.screen === 'diagnostics') void showDiagnostic().catch(() => {});
  });
})();
