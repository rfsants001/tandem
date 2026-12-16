(() => {
  const api = window.tandem?.workflow;
  if (!api) return;
  const at = (id) => document.getElementById(id);
  const osTheme = matchMedia('(prefers-color-scheme: dark)');
  const screens = [...document.querySelectorAll('[data-screen]')];
  const modeNames = { lan: 'Rede local', zerotier: 'ZeroTier', tailscale: 'Tailscale' };
  let saved;
  let game;
  let gameRevision = 0;
  let packagePhase;
  let packageReady = Promise.resolve();
  let packageRequest = 0;
  let reviewRevision;
  let reviewId;
  let authoringAnalysis;
  let modelRequest = 0;
  let sessionContext;
  let activeState = 'idle';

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
    at('provider-key').value = '';
    at('provider-status').textContent = '';
    at('provider-credentials').hidden = !apiMode;
    at('provider-key-field').hidden = !apiMode;
    at('provider-forget').hidden = !apiMode;
    at('chatgpt-plan-controls').hidden = provider !== 'codex-account';
    if (provider === 'codex-account') updateChatGPT('status').catch((error) => {
      at('chatgpt-plan-status').textContent = displayError(error);
    });
  }
  async function updateChatGPT(action, id) {
    if (action === 'connect') at('chatgpt-plan-status').textContent = 'Conclua a autorização no navegador…';
    const state = await api.chatgptAccount(action, id);
    const selected = state.profiles.find((item) => item.id === state.active);
    const field = at('chatgpt-profile');
    field.replaceChildren(new Option('Selecione uma conexão', ''), ...state.profiles.map((item, index) =>
      new Option((item.email || 'Conta ChatGPT') + ' · Conexão ' + (index + 1), item.id)));
    field.value = state.active ?? '';
    field.hidden = state.profiles.length === 0;
    at('chatgpt-disconnect').hidden = !selected?.connected;
    at('chatgpt-add').hidden = state.profiles.length === 0;
    at('chatgpt-connect').textContent = selected ? 'Reconectar ao ChatGPT' : 'Continuar com ChatGPT';
    at('chatgpt-plan-status').textContent = !state.revoked ? 'Sessão removida deste PC. Confira a revogação nas configurações do ChatGPT.'
      : selected?.sharing ? 'Uso do plano ChatGPT habilitado.'
        : selected?.connected ? 'Autorize o uso do plano para gerar receitas.' : 'Conecte sua conta do ChatGPT.';
    if (authoringAnalysis && at('authoring-provider').value === 'codex-account') await loadRecipeModels();
  }
  on('chatgpt-connect', () => updateChatGPT('connect', at('chatgpt-profile').value || undefined), 'chatgpt-plan-status');
  on('chatgpt-add', () => updateChatGPT('connect'), 'chatgpt-plan-status');
  on('chatgpt-disconnect', () => updateChatGPT('disconnect'), 'chatgpt-plan-status');
  on('chatgpt-usage', () => updateChatGPT('usage'), 'chatgpt-plan-status');
  at('chatgpt-profile').addEventListener('change', () => {
    const id = at('chatgpt-profile').value;
    if (id) updateChatGPT('select', id).catch((error) => { at('chatgpt-plan-status').textContent = displayError(error); });
  });
  at('setting-provider').addEventListener('change', renderAiControls);
  on('provider-test', async () => {
    const provider = at('setting-provider').value;
    const key = at('provider-key').value.trim() || undefined;
    at('provider-key').value = '';
    const result = await api.testAiProvider(provider, key);
    if (at('setting-provider').value !== provider) return;
    const messages = {
      ready: 'Acesso à API confirmado. Modelos disponíveis: ' + result.models.length + '.',
      'key-required': 'Informe sua chave da API para testar a conexão.',
    };
    at('provider-status').textContent = messages[result.status];
  }, 'provider-status');
  on('provider-forget', async () => {
    const provider = at('setting-provider').value;
    await api.removeAiKey(provider);
    if (at('setting-provider').value === provider) at('provider-status').textContent = 'Chave removida deste PC.';
  }, 'provider-status');

  async function draftPilot(choice) {
    const id = document.documentElement.dataset.selectedGame;
    const revision = gameRevision;
    if (!id) throw new Error('Selecione o jogo na Biblioteca.');
    const model = at('local-ai-model').value || (await detectAi()).models[0];
    if (!model) throw new Error('Configure um modelo no Ollama.');
    at('draft-result').hidden = true;
    at('draft-progress').hidden = false;
    at('draft-status').textContent = 'Verificando pacote e preparando o roteiro de teste…';
    try {
      const draft = await api.draftPilot(id, model, choice);
      if (revision !== gameRevision) return;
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
  }
  on('draft-pilot', () => chooseMod('draft'), 'draft-status');
  function previousSession(id) {
    try { return JSON.parse(localStorage.getItem('tandem.last-session.' + id)); }
    catch { return null; }
  }
  function showPreviousSession(id, installed) {
    const prior = installed && previousSession(id);
    at('resume-session').hidden = at('recent-session').hidden = !prior;
    if (prior) at('recent-session').textContent = 'Última partida · ' + new Date(prior.finished).toLocaleString('pt-BR')
      + (prior.version ? ' · Mod ' + prior.version : '');
  }
  on('launch-solo', async () => {
    if (await api.launchSolo(packageTarget())) at('package-state').textContent = 'Jogo iniciado em modo solo.';
  }, 'package-state');
  on('check-invite', async () => {
    const code = at('inspect-invite').value.trim();
    const invite = await api.inspectInvite(code);
    if (!invite.detected && !game) {
      at('invite-feedback').textContent = 'O jogo do convite não foi encontrado. Instale ou adicione a pasta do jogo.';
      return;
    }
    if (invite.detected && game?.id !== invite.gameId) {
      document.dispatchEvent(new CustomEvent('tandem:select-library-game', { detail: invite.gameId }));
    }
    await packageReady;
    if (game && packagePhase === 'installed' && (game.id === invite.gameId || !invite.detected)) {
      await openSession();
      at('session-role').value = 'join';
      at('session-role').dispatchEvent(new Event('change'));
      at('session-peer').value = code;
      at('session-peer').focus();
      at('invite-feedback').textContent = 'Convite preenchido. Confira a rede e revise a sessão.';
      return;
    }
    at('invite-feedback').textContent = invite.detected
      ? 'Jogo encontrado. Selecione-o e use o convite em Jogar junto para conferir o pacote e a rede.'
      : 'Jogo fora da lista do convite. Selecione a instalação local e confira o pacote em Jogar junto.';
  }, 'invite-feedback');
  on('resume-session', async () => {
    const prior = previousSession(packageTarget());
    if (!prior) return;
    await openSession();
    at('session-role').value = prior.role === 'host' ? 'host' : 'join';
    at('session-role').dispatchEvent(new Event('change'));
    at('session-peer').value = prior.peer || '';
    const routes = at('session-route');
    const same = [...routes.options].find((option) => option.value.split('|')[0] === prior.mode);
    if (same) routes.value = same.value;
    renderRouteStatus();
    at('session-status').textContent = 'Sessão anterior carregada. Revise o build e a rede para abrir.';
  }, 'session-status');

  function packageTarget() {
    if (!game) throw new Error('Selecione o jogo na Biblioteca.');
    return game.id;
  }

  function clearReview() {
    reviewRevision = undefined;
    at('review-package').hidden = true;
    at('hud-options').hidden = true;
    at('hud-status').textContent = '';
  }

  function setRecipe(recipe) {
    at('mod-recipe').value = recipe ? JSON.stringify(recipe, null, 2) : '';
    const blank = !at('mod-recipe').value.trim();
    at('compile-mod').disabled = blank;
    at('copy-mod-recipe').disabled = blank;
  }
  function resetAuthoring() {
    ++modelRequest;
    authoringAnalysis = undefined;
    at('create-mod').setAttribute('aria-expanded', 'false');
    for (const id of ['mod-authoring', 'authoring-build', 'authoring-steps', 'review-analyzed-package']) at(id).hidden = true;
    at('authoring-status').textContent = '';
    setRecipe(null);
  }
  async function loadRecipeModels() {
    const request = ++modelRequest;
    const provider = at('authoring-provider').value;
    const model = at('authoring-model');
    at('generate-mod-plan').disabled = model.disabled = true;
    model.replaceChildren(new Option('Buscando modelos…', ''));
    const feedback = at('authoring-provider-status');
    feedback.textContent = '';
    try {
      const list = provider === 'ollama' && authoringAnalysis
        ? authoringAnalysis.models.map((id) => ({ id, label: id })) : await api.recipeModels(provider);
      if (request !== modelRequest) return;
      model.replaceChildren(...(list.length ? list.map(({ id, label }) => new Option(label, id))
        : [new Option('Nenhum modelo disponível', '')]));
      at('generate-mod-plan').disabled = model.disabled = list.length === 0;
      feedback.textContent = list.length && provider === 'codex-account' ? 'Usando o plano ChatGPT.'
        : list.length && provider === 'claude-api' ? 'Usando sua chave do Claude Console.' : '';
    } catch (error) {
      if (request !== modelRequest) return;
      model.replaceChildren(new Option('Nenhum modelo disponível', ''));
      feedback.textContent = displayError(error);
    }
  }
  at('authoring-provider').addEventListener('change', loadRecipeModels);
  function openAuthoring() {
    at('mod-authoring').hidden = false;
    at('create-mod').setAttribute('aria-expanded', 'true');
    at('mod-authoring-title').focus();
    at('analyze-build').click();
  }
  on('create-mod', () => chooseMod('review'), 'package-state');
  on('analyze-build', async () => {
    const revision = gameRevision;
    authoringAnalysis = undefined;
    ++modelRequest;
    at('authoring-steps').hidden = at('review-analyzed-package').hidden = at('authoring-build').hidden = true;
    at('authoring-status').textContent = 'Identificando o build…';
    const result = await api.analyzeNewMod(packageTarget());
    if (revision !== gameRevision) return;
    at('authoring-build').textContent = result.engine + (result.build
      ? ' · ' + result.executable + ' · build ' + result.build.slice(0, 12) : '');
    at('authoring-build').hidden = false;
    if (result.runtime === 'bepinex-il2cpp') {
      const status = {
        matched: 'Encontramos um pacote do catálogo para este build.',
        'build-mismatch': 'O catálogo tem um pacote para este jogo, mas os arquivos deste build são diferentes.',
        unavailable: 'Este build ainda precisa de um adaptador IL2CPP aprovado.',
      };
      at('review-analyzed-package').hidden = result.packageStatus !== 'matched';
      at('authoring-status').textContent = status[result.packageStatus];
      return;
    }
    if (result.projectKit) {
      at('authoring-status').textContent = 'Há arquivos de integração para projetos desta engine.';
      return;
    }
    authoringAnalysis = result;
    const provider = at('authoring-provider');
    if (Array.from(provider.options).some(({ value }) => value === saved?.ai)) provider.value = saved.ai;
    at('authoring-build').hidden = at('authoring-steps').hidden = false;
    at('authoring-status').textContent = result.worldCompatibility
      ? 'Este build pode usar a interação de mundo do adaptador. Teste a partida e o save com dois PCs.'
      : 'Este build permite testar presença e avatares. Interação de mundo e save compartilhado exigem um adaptador validado.';
    await loadRecipeModels();
  }, 'authoring-status');
  on('review-analyzed-package', () => chooseMod('review'), 'authoring-status');
  on('generate-mod-plan', async () => {
    const revision = gameRevision;
    at('authoring-status').textContent = 'Gerando parâmetros para o marcador…';
    const recipe = await api.generateNewMod(packageTarget(), at('authoring-model').value, at('authoring-provider').value);
    if (revision !== gameRevision) return;
    setRecipe(recipe);
    at('authoring-status').textContent = 'Receita da IA pronta. Confira os parâmetros antes de compilar.';
  }, 'authoring-status');
  on('import-installed-recipe', async () => {
    const revision = gameRevision;
    const plan = await api.importMod(packageTarget());
    if (plan && revision === gameRevision) showInstallPlan(plan);
  }, 'package-state');
  on('import-shared-mod', async () => {
    const revision = gameRevision;
    const plan = await api.importMod(packageTarget());
    if (!plan || revision !== gameRevision) return;
    showInstallPlan(plan);
    at('authoring-status').textContent = 'Receita importada e recompilada. Revise o pacote antes de aplicar.';
  }, 'authoring-status');
  for (const [id, status] of [['export-installed-mod', 'package-state'], ['export-reviewed-mod', 'install-status']]) {
    on(id, async () => {
      const revision = gameRevision;
      if (await api.exportMod(packageTarget(), id === 'export-reviewed-mod') && revision === gameRevision) {
        at(status).textContent = 'Arquivo exportado. No outro PC, use Importar mod de outro PC.';
      }
    }, status);
  }
  on('use-mod-template', () => {
    if (!authoringAnalysis) return;
    setRecipe(authoringAnalysis.recipe);
    at('authoring-status').textContent = 'Receita inicial carregada para este build.';
  }, 'authoring-status');
  at('mod-recipe').addEventListener('input', () => {
    const blank = !at('mod-recipe').value.trim();
    at('compile-mod').disabled = blank;
    at('copy-mod-recipe').disabled = blank;
  });
  on('copy-mod-recipe', async () => {
    await api.copyModRecipe(JSON.parse(at('mod-recipe').value));
    at('authoring-status').textContent = 'Receita copiada. Use-a no segundo PC.';
  }, 'authoring-status');
  on('compile-mod', async () => {
    const revision = gameRevision;
    clearReview();
    at('authoring-status').textContent = 'Compilando o adaptador local…';
    const plan = await api.compileNewMod(packageTarget(), at('mod-recipe').value.trim());
    if (revision !== gameRevision) return;
    showInstallPlan(plan);
    at('authoring-status').textContent = 'Pacote experimental compilado. Revise, instale e teste o marcador em dois PCs.';
  }, 'authoring-status');

  function isSkyrim(entry) {
    return /^(?:The Elder Scrolls V:\s*)?Skyrim(?:$|[:\s])/i.test(entry?.name || '')
      || /(?:^|[\\/])(?:skyrimse|tesv)\.exe$/i.test(entry?.executable?.path || '');
  }
  async function refreshSkyrim(entry) {
    const revision = gameRevision;
    at('skyrim-panel').hidden = !isSkyrim(entry) || !api.skyrimStatus;
    at('skyrim-play').hidden = at('skyrim-install').hidden = true;
    if (at('skyrim-panel').hidden) return;
    at('skyrim-status').textContent = 'Conferindo edição, build e dependências…';
    try {
      const state = await api.skyrimStatus(entry.id);
      if (revision !== gameRevision) return;
      if (!state.supported) {
        at('skyrim-status').textContent = 'Este build não corresponde a uma edição x64 compatível com Skyrim Together Reborn.';
      } else if (state.missing.length) {
        at('skyrim-status').textContent = 'Build ' + state.build + ' · Dependências ausentes: ' + state.missing.join(', ');
      } else if (!state.ready) {
        at('skyrim-status').textContent = 'Build ' + state.build + ' · Dependências encontradas. Selecione o ZIP oficial da variante correspondente.';
        at('skyrim-install').hidden = false;
      } else {
        at('skyrim-status').textContent = 'Build ' + state.build + ' · Skyrim Together Reborn 1.8.4 validado.';
        const network = await api.routes();
        if (revision !== gameRevision) return;
        const field = at('skyrim-route');
        field.replaceChildren(...network.available.map(({ mode, name, address }) => new Option(name + ' · ' + address, mode + '|' + address)));
        at('skyrim-host').disabled = network.available.length === 0;
        at('skyrim-play').hidden = false;
      }
    } catch (error) {
      if (revision === gameRevision) at('skyrim-status').textContent = displayError(error);
    }
  }
  on('skyrim-recheck', () => refreshSkyrim(game), 'skyrim-feedback');
  on('skyrim-install', async () => {
    const revision = gameRevision;
    const plan = await api.planSkyrim(packageTarget());
    if (plan && revision === gameRevision) showInstallPlan(plan);
  }, 'skyrim-feedback');
  on('skyrim-host', async () => {
    const [mode, address] = at('skyrim-route').value.split('|');
    const { endpoint } = await api.hostSkyrim(packageTarget(), mode, address);
    at('skyrim-stop').hidden = false;
    at('skyrim-feedback').textContent = 'Servidor iniciado e convite copiado. No jogo, use o menu do mod para conectar em ' + endpoint + '.';
  }, 'skyrim-feedback');
  on('skyrim-stop', async () => {
    if (await api.stopSkyrimServer()) at('skyrim-feedback').textContent = 'Servidor encerrado.';
    at('skyrim-stop').hidden = true;
  }, 'skyrim-feedback');
  async function openSkyrim(withInvite) {
    const code = withInvite ? at('skyrim-invite').value.trim() : undefined;
    if (withInvite && !code) throw new Error('Cole o convite do Skyrim Together.');
    const result = await api.openSkyrim(packageTarget(), code);
    at('skyrim-feedback').textContent = result.endpoint
      ? 'Endereço copiado. No Skyrim Together, abra F2 → Connect e cole ' + result.endpoint + '.'
      : 'Carregue um save após Helgen e abra F2 → Connect no jogo.';
  }
  on('skyrim-open', () => openSkyrim(false), 'skyrim-feedback');
  on('skyrim-join', () => openSkyrim(true), 'skyrim-feedback');

  async function refreshPackageState() {
    const entry = game;
    const request = ++packageRequest;
    const supported = Boolean(entry?.profile);
    packagePhase = undefined;
    at('plan-package').hidden = true;
    at('import-installed-recipe').hidden = at('export-installed-mod').hidden = true;
    at('change-game-avatar').hidden = at('upgrade-avatar-mod').hidden = at('save-marker-panel').hidden = true;
    at('save-marker-list').replaceChildren();
    at('import-package').hidden = true;
    at('restore-package').hidden = true;
    at('restore-save').hidden = true;
    at('open-session').hidden = at('launch-solo').hidden = true;
    showPreviousSession(entry?.id, false);
    at('game-diagnostic').hidden = !entry;
    at('variant-tools').hidden = true;
    at('create-mod').hidden = true;
    at('package-state').textContent = entry && entry.status !== 'unavailable' ? 'Consultando instalação…' : '';
    if (!entry || entry.status === 'unavailable') return;
    try {
      const phase = await api.packageStatus(entry.id);
      if (request !== packageRequest) return;
      packagePhase = phase;
      at('plan-package').hidden = phase !== null;
      at('plan-package').textContent = supported ? 'Revisar pacote' : 'Buscar pacote compatível';
      at('import-package').hidden = phase !== null;
      at('restore-package').hidden = phase === null;
      at('open-session').hidden = phase !== 'installed' || isSkyrim(entry);
      showPreviousSession(entry.id, phase === 'installed');
      at('restore-save').hidden = phase !== 'installed' || isSkyrim(entry);
      at('variant-tools').hidden = !supported || phase !== null;
      at('create-mod').hidden = phase !== null;
      if (phase !== null) resetAuthoring();
      at('package-state').textContent = phase === 'installed' ? 'Instalação gerenciada pelo Tandem.'
        : phase ? 'Instalação incompleta. Restaure os arquivos para continuar.'
          : supported ? 'Revise o pacote antes de instalar o mod.' : '';
      if (phase === 'installed') {
        const [shareable, avatar] = await Promise.all([api.canExportMod?.(entry.id), api.gameAvatar?.(entry.id)]);
        if (request === packageRequest) {
          at('export-installed-mod').hidden = at('launch-solo').hidden = !shareable;
          at('import-installed-recipe').hidden = !shareable;
          at('change-game-avatar').hidden = !avatar?.kaykitAvatars;
          at('upgrade-avatar-mod').hidden = !avatar?.canUpgrade;
          at('save-marker-panel').hidden = !avatar?.saveMarkers;
          if (avatar?.saveMarkers) await loadSaveMarkers(entry.id);
        }
      }
    } catch (error) {
      if (request === packageRequest) at('package-state').textContent = displayError(error);
    }
  }

  const hudInputs = {
    corner: at('hud-corner'), palette: at('hud-palette'), size: at('hud-size'), language: at('hud-language'),
  };
  function hudValues() {
    return Object.fromEntries(Object.entries(hudInputs).map(([field, control]) => [field, control.value]));
  }
  function showHudPreview() {
    const { corner, palette, size, language } = hudValues();
    const preview = at('hud-preview');
    preview.dataset.corner = corner;
    preview.dataset.palette = palette;
    preview.dataset.size = size;
    at('hud-preview-status').hidden = corner === 'Off';
    at('hud-preview-status').textContent = language === 'English' ? 'Waiting for players' : 'Aguardando jogador';
  }
  function showInstallPlan(plan, focus = true) {
    reviewRevision = gameRevision;
    reviewId = plan.reviewId;
    at('review-title').textContent = (plan.replacing ? 'Revisar atualização · ' : 'Revisar pacote · ') + plan.version;
    at('review-files').replaceChildren(...plan.changes.map((change) => {
      const item = document.createElement('li');
      item.textContent = change.path + (change.before ? ' · backup e substituição' : ' · novo arquivo');
      return item;
    }));
    at('install-status').textContent = plan.changes.length + ' arquivos a alterar.'
      + (plan.replacing ? ' A versão atual permanece até a confirmação.' : '');
    at('review-package').hidden = false;
    at('export-reviewed-mod').hidden = !plan.shareable;
    at('apply-package').disabled = false;
    at('hud-options').hidden = !plan.hud;
    if (plan.hud) {
      for (const [field, control] of Object.entries(hudInputs)) control.value = plan.hud[field];
      showHudPreview();
      at('update-hud-plan').disabled = true;
    }
    if (focus) at('review-title').focus();
  }

  for (const control of Object.values(hudInputs)) control.addEventListener('change', () => {
    showHudPreview();
    at('apply-package').disabled = true;
    at('update-hud-plan').disabled = false;
    at('hud-status').textContent = 'Atualize o plano para incluir as escolhas deste PC.';
  });
  at('update-hud-plan').addEventListener('click', async () => {
    const revision = gameRevision;
    const fieldset = at('hud-options');
    fieldset.disabled = true;
    try {
      const plan = await api.configureHud(packageTarget(), hudValues());
      if (revision !== gameRevision || at('review-package').hidden) return;
      showInstallPlan(plan, false);
      at('hud-status').textContent = 'Preferências incluídas no plano.';
      at('apply-package').focus();
    } catch (error) {
      if (revision === gameRevision) at('hud-status').textContent = displayError(error);
    } finally {
      fieldset.disabled = false;
    }
  });

  async function reviewPackage(importPackage, choice) {
    clearReview();
    const revision = gameRevision;
    try {
      const plan = await api.plan(packageTarget(), importPackage, choice);
      if (plan && revision === gameRevision) showInstallPlan(plan);
    } catch (error) {
      if (revision === gameRevision) throw error;
    }
  }
  const modDialog = at('mod-choice-dialog');
  let modChoices;
  function officialModLink(source) {
    const link = document.createElement('a');
    link.href = source;
    link.textContent = 'Fonte oficial';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function appendModEvidence(item, mod) {
    const build = mod.executable ? [mod.executable, mod.build].filter(Boolean).join(' · ') : 'Build local não identificado';
    const labels = {
      'build-verified': 'Arquivos do build conferidos contra o manifesto aprovado.',
      incompatible: 'Build incompatível segundo o publicador.',
      unknown: 'Compatibilidade com o build não confirmada.',
      'publisher-supported': 'Build listado pelo publicador. ' + (mod.release?.variant ?? ''),
    };
    const dependencies = (mod.dependencies || []).map(({ name, delivery }) =>
      name + (delivery === 'bundled' ? ' (incluído)' : ' (instalação separada)'));
    if (mod.release?.dependency) dependencies.push(mod.release.dependency + ' (instalação separada)');
    const details = document.createElement('p');
    details.textContent = build + ' · ' + labels[mod.compatibility];
    item.append(details);
    if (dependencies.length) {
      const line = document.createElement('p');
      line.textContent = 'Dependências · ' + dependencies.join(' · ');
      item.append(line);
    }
    if (mod.connection) {
      const line = document.createElement('p');
      line.textContent = mod.connection.mode === 'steam-friends' ? mod.connection.join
        : (mod.connection.mode === 'direct' ? 'Conexão direta' : 'Servidor dedicado')
          + ' · ' + mod.connection.port + '/' + mod.connection.transport.toUpperCase() + ' · ' + mod.connection.join;
      item.append(line);
    }
    item.append(officialModLink(mod.source));
    if (mod.official?.available && mod.official.releases.length) {
      const releases = document.createElement('details');
      const heading = document.createElement('summary');
      heading.textContent = 'Versões publicadas na fonte oficial';
      const list = document.createElement('ul');
      list.append(...mod.official.releases.map(({ version, prerelease, source }) => {
        const row = document.createElement('li');
        const link = officialModLink(source);
        link.textContent = version + (prerelease ? ' · Prévia' : '')
          + (version === mod.version ? ' · Versão analisada' : ' · Compatibilidade pendente');
        row.append(link);
        return row;
      }));
      releases.append(heading, list);
      item.append(releases);
    } else if (mod.official && !mod.official.available) {
      const line = document.createElement('p');
      line.textContent = 'A fonte está indisponível agora. Exibindo o registro do catálogo.';
      item.append(line);
    }
  }
  function showExternalMods(mods) {
    const list = at('external-mod-evidence');
    list.hidden = mods.length === 0;
    list.replaceChildren(...mods.map((mod) => {
      const item = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = mod.name + ' · versão ' + mod.version;
      item.append(name);
      appendModEvidence(item, mod);
      const install = document.createElement('p');
      install.textContent = mod.id === 'skyrim-together-reborn'
        ? 'Use o painel Skyrim Together na Biblioteca para conferir as dependências e revisar o ZIP.'
        : mod.canReview ? 'Em Campanha, confira o arquivo do mod antes de gerar vínculos com a IA. A análise não instala o mod.'
        : 'A instalação exige um pacote aprovado para este build.';
      item.append(install);
      return item;
    }));
  }
  on('recommend-mod', async () => {
    const choice = modChoices;
    if (!choice || choice.revision !== gameRevision) return;
    at('mod-ai-result').textContent = 'Consultando o provedor de IA…';
    try {
      const result = await api.recommendMod(packageTarget(), game.name);
      if (choice !== modChoices || !modDialog.open || choice.revision !== gameRevision) return;
      const index = choice.mods.findIndex(({ slug, version }) => slug + '@' + version === result.id);
      const recommendation = index >= 0 ? choice.mods[index] : choice.external.find((mod) => mod.id === result.id);
      if (index >= 0) at('mod-choice-list').querySelectorAll('input')[index].checked = true;
      const text = recommendation
        ? result.explanation.includes(recommendation.name) ? 'A IA recomenda este mod. ' : 'A IA indicou ' + recommendation.name + '. '
        : result.suggestion ? 'Sugestão sem verificação: ' + result.suggestion + '. ' : '';
      at('mod-ai-result').textContent = text + result.explanation;
    } catch (error) {
      if (choice === modChoices && modDialog.open) at('mod-ai-result').textContent = displayError(error);
    }
  }, 'mod-ai-result');
  async function chooseMod(action) {
    if (!api.modChoices) return action === 'draft' ? draftPilot() : reviewPackage(false);
    const revision = gameRevision;
    const result = await api.modChoices(packageTarget());
    if (revision !== gameRevision) return;
    modChoices = { revision, action, mods: result.mods, external: result.external || [] };
    at('mod-ai-result').textContent = '';
    showExternalMods(modChoices.external.filter((item) =>
      !result.mods.some((mod) => mod.slug === item.packageSlug && mod.version === item.version)));
    const list = at('mod-choice-list');
    list.replaceChildren(...result.mods.map(({ name, version, source, slug }, index) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'catalog-mod';
      input.value = String(index);
      input.checked = index === 0;
      label.append(input, document.createTextNode(' ' + name + ' · versão ' + version + ' · build verificado'));
      const option = document.createElement('div');
      option.append(label);
      const evidence = modChoices.external.find((item) => item.packageSlug === slug && item.version === version);
      if (evidence) appendModEvidence(option, evidence);
      else if (source) option.append(officialModLink(source));
      return option;
    }));
    const found = result.mods.length > 0;
    at('mod-choice-field').hidden = at('confirm-mod-choice').hidden = !found;
    at('new-mod-choice').hidden = !result.canCreate;
    at('campaign-choice').hidden = !api.campaignInfo || !game?.executable;
    at('export-integration-kit').hidden = !result.projectKit;
    at('confirm-mod-choice').textContent = action === 'draft' ? 'Planejar teste com este mod' : 'Revisar mod selecionado';
    at('mod-choice-summary').textContent = found ? 'Escolha o pacote que você quer usar.'
      : modChoices.external.some(mod => mod.canReview) ? 'Há um mod para análise. A instalação automática ainda não foi validada.'
      : result.hasOtherBuild ? 'Os pacotes encontrados correspondem a outro build deste jogo.'
        : 'Nenhum pacote aprovado para este build foi encontrado.';
    at('mod-choice-status').textContent = result.projectKit
      ? 'A integração experimental exige acesso ao projeto ou ao ponto de extensão autorizado do jogo.'
      : result.canCreate ? ''
      : 'Você pode ensaiar uma campanha com IA. Jogar exige uma integração compatível com este build.';
    if (!modDialog.open) modDialog.showModal();
    (list.querySelector('input') || (result.canCreate ? at('new-mod-choice') : at('cancel-mod-choice'))).focus();
  }
  on('confirm-mod-choice', async () => {
    if (modChoices?.revision !== gameRevision) return;
    const input = modDialog.querySelector('input[name="catalog-mod"]:checked');
    const choice = input && modChoices.mods[Number(input.value)];
    if (!choice) return;
    const { slug, version } = choice;
    if (modChoices.action === 'draft') {
      await draftPilot({ slug, version });
    } else {
      await reviewPackage(false, { slug, version });
    }
    modDialog.close();
    if (!at('review-package').hidden) at('review-title').focus();
  }, 'mod-choice-status');
  on('export-integration-kit', async () => {
    if (modChoices?.revision !== gameRevision) return;
    if (await api.exportEngineKit(packageTarget())) at('mod-choice-status').textContent = 'Arquivos exportados.';
  }, 'mod-choice-status');
  on('new-mod-choice', () => {
    if (modChoices?.revision !== gameRevision) return;
    modDialog.close();
    openAuthoring();
  }, 'mod-choice-status');
  on('cancel-mod-choice', () => modDialog.close());
  on('plan-package', () => chooseMod('review'));
  on('import-package', () => reviewPackage(true));
  on('cancel-package', () => {
    clearReview();
    at('install-status').textContent = 'Revisão cancelada.';
    at('plan-package').focus();
  });
  api.onVariantProgress((stage) => { at('draft-status').textContent = stage + '…'; });
  on('create-variant', async () => {
    const id = packageTarget();
    const revision = gameRevision;
    const prompt = at('variant-request').value.trim();
    if (!id || !prompt) throw new Error('Selecione o jogo e descreva as regras da variante.');
    const model = at('local-ai-model').value || (await detectAi()).models[0];
    if (!model) throw new Error('Configure um modelo no Ollama.');
    if (revision !== gameRevision) return;
    clearReview();
    at('draft-result').hidden = true;
    at('draft-progress').hidden = false;
    try {
      const variant = await api.createVariant(id, model, prompt);
      if (revision !== gameRevision) return;
      at('draft-result').textContent = variant.preview;
      at('draft-result').hidden = false;
      at('draft-status').textContent = 'Variante pronta. Revise os arquivos antes de aplicar.';
      showInstallPlan(variant.plan);
    } finally {
      at('draft-progress').hidden = true;
    }
  }, 'draft-status');
  on('apply-package', async () => {
    if (reviewRevision !== gameRevision) return;
    const revision = gameRevision;
    at('install-status').textContent = 'Confirme a instalação. O pacote será verificado pelo antivírus antes de copiar arquivos.';
    if (!await api.apply(reviewId)) {
      if (revision === gameRevision) at('install-status').textContent = 'Instalação cancelada.';
      return;
    }
    if (revision !== gameRevision) return;
    clearReview();
    at('install-status').textContent = 'Pacote aplicado.';
    await refreshPackageState();
    await refreshSkyrim(game);
    if (revision === gameRevision) (isSkyrim(game) ? at('skyrim-open') : at('open-session')).focus();
  });
  on('restore-package', async () => {
    const revision = gameRevision;
    clearReview();
    try {
      const result = await api.restore(packageTarget());
      if (result && revision === gameRevision) {
        const summary = result.recovered ? 'Atualização interrompida. A versão anterior foi recuperada.' : result.conflicts.length ? 'Arquivos alterados foram preservados: ' + result.conflicts.join(', ')
          : 'Arquivos gerenciados restaurados.';
        at('install-status').textContent = summary + (result.preserved?.length ? ' As preferências locais do HUD foram mantidas.' : '');
      }
    } finally {
      if (revision === gameRevision) {
        if (!sessionContext) at('screen-play').hidden = true;
        invalidateSessionPlan();
        await refreshPackageState();
      }
    }
  });
  async function loadSaveMarkers(id) {
    const revision = gameRevision;
    const markers = await api.saveMarkers(id);
    if (revision !== gameRevision) return;
    at('save-marker-list').replaceChildren(...markers.map((marker) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.className = 'button';
      button.type = 'button';
      const when = new Date(marker.id.slice(0, 23).replace(/T(\d\d)-(\d\d)-(\d\d)\./, 'T$1:$2:$3.') + 'Z');
      button.textContent = 'Restaurar · ' + marker.label + (Number.isFinite(when.getTime()) ? ' · ' + when.toLocaleString('pt-BR') : '');
      button.addEventListener('click', async () => {
        try {
          if (await api.restoreSave(id, marker.id) && revision === gameRevision) {
            at('install-status').textContent = 'Marcador restaurado · ' + marker.label;
          }
        } catch (error) {
          if (revision === gameRevision) at('install-status').textContent = displayError(error);
        }
      });
      item.append(button);
      return item;
    }));
  }
  on('save-marker', async () => {
    const revision = gameRevision;
    const label = at('save-marker-name').value.trim();
    if (!label) throw new Error('Digite um nome para o marcador.');
    if (await api.saveMarker(packageTarget(), label) && revision === gameRevision) {
      at('save-marker-name').value = '';
      at('install-status').textContent = 'Marcador salvo · ' + label;
      await loadSaveMarkers(packageTarget());
    }
  }, 'install-status');
  on('restore-save', async () => {
    const revision = gameRevision;
    const restored = await api.restoreSave(packageTarget());
    if (restored && revision === gameRevision) at('install-status').textContent = 'Backup do progresso restaurado.';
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
  let sessionRevision = 0;
  let preparedSession;
  let avatarSettingsGame;
  const reducedAvatarMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const avatarDialog = at('avatar-dialog');
  const avatarCards = [...avatarDialog.querySelectorAll('.avatar-option:not(#custom-option)')].map((label) => {
    const input = label.querySelector('input');
    const image = label.querySelector('img');
    return { label, input, image, still: image.getAttribute('src'),
      name: label.querySelector('span'), clip: 'avatars/' + input.value + '-motion.webp', failed: false };
  });
  function refreshAvatarMotion() {
    for (const card of avatarCards) {
      const { label, input, image, still, clip, failed } = card;
      const preview = avatarDialog.open && !input.disabled && !reducedAvatarMotion.matches && !failed
        && (input.checked || input.matches(':focus-visible') || label.matches(':hover'));
      const source = preview ? clip : still;
      if (image.getAttribute('src') !== source) image.src = source;
    }
  }
  for (const card of avatarCards) {
    card.label.addEventListener('mouseenter', refreshAvatarMotion);
    card.label.addEventListener('mouseleave', refreshAvatarMotion);
    card.image.addEventListener('error', () => {
      if (card.image.getAttribute('src') === card.clip) {
        card.failed = true;
        refreshAvatarMotion();
      }
    });
  }
  for (const event of ['change', 'focusin', 'focusout', 'close']) {
    avatarDialog.addEventListener(event, () => requestAnimationFrame(refreshAvatarMotion));
  }
  reducedAvatarMotion.addEventListener('change', refreshAvatarMotion);

  function invalidateSessionPlan() {
    sessionRevision++;
    preparedSession = undefined;
    at('session-result').hidden = true;
    at('session-status').textContent = '';
    if (at('avatar-dialog').open) at('avatar-dialog').close();
  }

  document.addEventListener('tandem:game-selected', ({ detail }) => {
    const changed = game?.id !== detail?.id;
    game = detail;
    if (changed) {
      gameRevision++;
      clearReview();
      resetAuthoring();
      invalidateSessionPlan();
      at('install-status').textContent = '';
      at('draft-status').textContent = '';
      at('draft-result').hidden = true;
      at('session-peer').value = '';
      if (!sessionContext) at('screen-play').hidden = true;
    }
    packageReady = refreshPackageState();
    void refreshSkyrim(game);
  });

  async function openSession() {
    if (!sessionContext && packagePhase !== 'installed') return;
    if (at('screen-library').hidden) showScreen('library');
    at('library-installed-view').click();
    at('screen-play').hidden = false;
    at('session-game').textContent = sessionContext?.name ?? game.name;
    at('session-title').focus({ preventScroll: true });
    at('screen-play').scrollIntoView({ block: 'nearest' });
    if (!sessionContext) await loadRoutes();
  }

  on('open-session', openSession, 'session-status');
  on('session-shortcut', openSession, 'session-feedback');
  on('close-session', () => {
    invalidateSessionPlan();
    at('screen-play').hidden = true;
    at('open-session').focus();
  });

  function renderRouteStatus() {
    if (!currentNetwork) return;
    const field = at('session-route');
    const mode = field.value.split('|')[0];
    const status = mode ? modeNames[mode] + ' disponível.' : currentNetwork.available.length
      ? 'Selecione uma interface com IPv4 ativo.' : 'Nenhuma interface tem um IPv4 disponível.';
    at('route-status').textContent = [status, zeroTierMessages[currentNetwork.zeroTierIssue]].filter(Boolean).join(' ');
    field.disabled = currentNetwork.available.length === 0;
    at('prepare-session').disabled = preparing || !field.value || packagePhase !== 'installed';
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
          invalidateSessionPlan();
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
    if (at('screen-library').hidden || at('screen-play').hidden || sessionContext || preparing) return;
    void loadRoutes().catch(() => { at('route-status').textContent = 'Não foi possível verificar as interfaces.'; });
  }, 5000);
  at('session-role').addEventListener('change', () => {
    at('peer-field').hidden = at('session-role').value === 'host';
    at('session-peer').required = !at('peer-field').hidden;
    invalidateSessionPlan();
  });
  at('session-peer').addEventListener('input', invalidateSessionPlan);
  at('session-route').addEventListener('change', () => {
    invalidateSessionPlan();
    renderRouteStatus();
  });
  at('session-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const selected = at('session-route').value;
    if (!selected || preparing || sessionContext || packagePhase !== 'installed') return;
    let [mode, local] = selected.split('|');
    const role = at('session-role').value === 'host' ? 'host' : 'client';
    const peer = role === 'client' ? at('session-peer').value.trim() : '';
    const invite = peer.startsWith('TDM1.') ? peer : undefined;
    const [remote, port, extra] = invite ? [] : peer.split(':');
    invalidateSessionPlan();
    if (role === 'client' && (extra !== undefined || (port !== undefined && (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)))) {
      at('session-status').textContent = 'Informe o IPv4 do anfitrião, com a porta opcional.';
      at('session-peer').focus();
      return;
    }
    const revision = sessionRevision;
    const target = game;
    preparing = true;
    renderRouteStatus();
    try {
      if (invite) {
        const details = await api.inspectInvite(invite);
        const route = currentNetwork?.available.find((item) => item.mode === details.mode && item.address === local)
          ?? currentNetwork?.available.find((item) => item.mode === details.mode);
        if (!route) throw new Error('A rede usada no convite não está disponível neste PC.');
        ({ mode, address: local } = route);
        at('session-route').value = mode + '|' + local;
      }
      const result = await api.sessionPlan({
        role, local, mode,
        ...(invite ? { invite } : role === 'client' ? { remote, ...(port === undefined ? {} : { remotePort: Number(port) }) } : {}),
        gameId: target.id,
      });
      if (!result || revision !== sessionRevision) return;
      preparedSession = { id: target.id, name: target.name, address: result.address, route: modeNames[mode], role, mode, peer, version: result.version,
        avatarSelection: result.avatarSelection === true, avatarModeSelection: result.avatarModeSelection === true,
        archaeologistAvatar: result.archaeologistAvatar === true, kaykitAvatars: result.kaykitAvatars === true, customAvatar: result.customAvatar === true, choice: result.choice };
      at('session-address').value = result.address;
      at('session-argument').value = result.argument;
      at('session-instruction').textContent = at('session-role').value === 'host'
        ? 'Você pode continuar seu save no jogo. O Tandem faz um backup antes de abrir e mantém o progresso gravado na partida.'
        : 'Abra pelo Tandem e aguarde a conexão no menu principal do jogo.';
      at('session-status').textContent = 'Parâmetros preparados. A conexão ainda precisa ser confirmada pelo mod.';
      if (['1.5.0', '1.6.0', '1.7.0', '1.8.0'].includes(result.version)) at('session-instruction').textContent +=
        ' No jogo: F7 para pronto, F8 para Vem aqui, F9 para Olha isso e F10 para Preciso de ajuda.';
      if (['1.6.0', '1.7.0', '1.8.0'].includes(result.version)) at('session-instruction').textContent +=
        ' Emotes: Shift+F5 para acenar e Shift+F6 para comemorar.';
      if (result.museum) at('session-instruction').textContent +=
        ' No museu, os dois podem pegar, soltar e encaixar ossos e colocar livros. O anfitrião mantém o progresso. Outras tarefas podem ser locais.';
      else if (result.customAvatar) at('session-instruction').textContent =
        'Este mod compartilha personagens, movimentos e emotes. Os objetos e o progresso deste jogo continuam locais.';
      if (result.version === '1.8.0') at('session-instruction').textContent += role === 'host'
        ? ' Confira o IP. Use Shift+F2 em até 30 s para aceitar. Shift+F3 recusa ou desconecta e fecha o acesso. Shift+F4 reabre para novos pedidos.'
        : ' Aguarde a autorização do anfitrião a cada conexão.' + (result.museum ? ' Entre no museu pelo perfil temporário e aguarde a sincronização.' : '');
      at('copy-prepared-address').hidden = role !== 'host';
      at('host-gameplay-options').hidden = !result.hostOptions;
      at('host-disposable').checked = at('host-readonly').checked = false;
      at('session-result').hidden = false;
      at('launch-session').focus();
    } catch (error) {
      if (revision === sessionRevision) at('session-status').textContent = displayError(error);
    } finally {
      preparing = false;
      renderRouteStatus();
    }
  });

  async function showSession() {
    const status = await api.sessionStatus();
    activeState = status.state;
    at('active-session').hidden = status.state === 'idle';
    at('session-form').hidden = status.state !== 'idle';
    at('session-shortcut').hidden = status.state === 'idle' || status.state === 'closed';
    const messages = {
      idle: '', waiting: 'Aguardando confirmação do mod.',
      'startup-timeout': 'O mod ainda não confirmou a sessão. Confira o runtime no Diagnóstico.',
      stale: 'O mod parou de atualizar. Confira o jogo.',
      'route-lost': 'A rota da sessão foi perdida.', closed: 'Jogo fechado. Sessão encerrada.',
      left: 'O mod confirmou a saída da sessão.', hosting: 'Você está hospedando. Aguardando participantes.',
      connected: 'Sessão confirmada. ' + status.count + ' participantes.',
    };
    at('runtime-session-status').textContent = messages[status.state];
    at('movement-proof').hidden = status.movementObserved === undefined;
    if (status.movementObserved !== undefined) at('movement-proof').textContent = status.scene === 'different'
      ? 'Jogadores em cenas diferentes. O avatar remoto está oculto.'
      : status.scene === 'unknown' ? 'Aguardando o jogo identificar a cena dos dois jogadores.'
        : status.movementObserved ? 'Movimento do outro jogador recebido neste PC.'
          : 'Peça ao outro jogador para se mover.';
    const network = status.network;
    if (sessionContext) {
      const summary = sessionContext.summary;
      if (summary.state !== status.state) {
        if (status.state === 'connected') ++summary.connections;
        summary.state = status.state;
      }
      if (status.scene && summary.scene !== status.scene) {
        if (summary.scene) ++summary.sceneChanges;
        summary.scene = status.scene;
      }
      if (Number.isFinite(network?.rttMs)) summary.maxRtt = Math.max(summary.maxRtt ?? 0, network.rttMs);
      summary.lastNetwork = network || summary.lastNetwork;
      if (status.state === 'closed') {
        const finished = Date.now();
        const { id, role, mode, peer, version } = sessionContext;
        const text = [
          'Relatório Tandem · ' + new Date(finished).toISOString(),
          'Duração: ' + Math.round((finished - summary.started) / 1000) + ' s',
          'Rede: ' + sessionContext.route,
          'Conexões observadas: ' + summary.connections,
          'Mudanças de estado de cena: ' + summary.sceneChanges,
          'Maior RTT observado: ' + (summary.maxRtt === undefined ? 'sem amostras' : summary.maxRtt + ' ms'),
          ...(summary.lastNetwork ? ['Pausas na última amostra: ' + summary.lastNetwork.stalls] : []),
        ].join('\n');
        try { localStorage.setItem('tandem.last-session.' + id, JSON.stringify({ role, mode, peer, version, finished })); }
        catch { /* O relatório pode ser copiado mesmo com o armazenamento indisponível. */ }
        if (game?.id === id) showPreviousSession(id, true);
        at('session-report-text').textContent = text;
      }
    }
    at('session-report').hidden = status.state !== 'closed' || !sessionContext;
    at('session-network').hidden = !network;
    if (network) at('session-network').textContent = 'Fila de rede: ' + (network.backlog ?? 'indisponível')
      + ' · Pausas reportadas: ' + network.stalls + ' · Falhas de envio: ' + network.sendFailures
      + ' · RTT: ' + (network.rttMs === undefined ? 'indisponível' : network.rttMs + ' ms')
      + [['rttP95Ms', 'RTT p95'], ['jitterMs', 'Variação'], ['jitterP95Ms', 'Variação p95'],
        ['actionMs', 'Confirmação'], ['actionP95Ms', 'Confirmação p95']]
        .map(([field, title]) => Number.isFinite(network[field]) ? ' · ' + title + ' ' + network[field] + ' ms' : '').join('')
      + (network.framePeakMs === undefined ? '' : ' · Pico de frame na amostra: ' + network.framePeakMs + ' ms');
    at('leave-session').hidden = status.state === 'closed';
    at('dismiss-session').hidden = status.state !== 'closed';
    at('copy-active-address').hidden = sessionContext?.role !== 'host' || !['hosting', 'connected'].includes(status.state);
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
    if (checkingSession || !sessionContext || activeState === 'closed') return;
    checkingSession = true;
    try { await showSession(); }
    catch { at('runtime-session-status').textContent = 'Não foi possível consultar a sessão.'; }
    finally { checkingSession = false; }
  }, 2500);

  async function launchPreparedSession(avatar, avatarMode) {
    const context = preparedSession;
    if (!context) return;
    const hostOptions = at('host-gameplay-options').hidden ? undefined : {
      disposable: at('host-disposable').checked, readonlyGuest: at('host-readonly').checked,
    };
    if (!await api.launchSession(avatar, avatarMode, hostOptions)) return;
    sessionContext = { ...context, summary: { started: Date.now(), connections: 0, sceneChanges: 0 } };
    invalidateSessionPlan();
    at('screen-play').hidden = false;
    at('session-game').textContent = context.name;
    at('active-route').textContent = context.route;
    at('active-address').textContent = context.address;
    at('session-feedback').textContent = '';
    await showSession();
    at('active-session-title').focus();
  }
  function openAvatarDialog(config, gameId) {
    avatarSettingsGame = gameId;
    at('avatar-title').textContent = gameId ? 'Trocar personagem' : 'Escolher avatar';
    at('confirm-avatar').textContent = gameId ? 'Salvar personagem' : 'Abrir jogo';
    at('avatar-status').textContent = '';
    at('avatar-mode-field').hidden = !config.avatarModeSelection;
    at('custom-option').hidden = at('custom-choice').disabled = !config.customAvatar;
    at('edit-outfit').hidden = !config.customAvatar;
    const archaeology = at('archaeologist-option');
    archaeology.hidden = archaeology.querySelector('input').disabled = !config.archaeologistAvatar;
    const radios = [...at('avatar-form').querySelectorAll('input[name="avatar"]')];
    const radio = radios.find((option) => option.value === config.choice?.avatar && !option.disabled) ?? radios[0];
    radio.checked = true;
    at('avatar-mode').value = config.choice?.mode ?? 'auto';
    at('avatar-explanation').textContent = gameId
      ? 'A escolha fica neste PC e vale na próxima vez que você abrir o jogo pelo Tandem.'
      : config.avatarModeSelection ? 'Escolha como você aparece para o outro jogador.'
        : 'Escolha o avatar de reserva para quando o visual do jogo não estiver disponível.';
    at('avatar-dialog').showModal();
    at('avatar-mode-field').hidden = !config.avatarModeSelection || at('custom-choice').checked;
    if (config.customAvatar) avatarDialog.dispatchEvent(new Event('preview-outfit'));
    (config.avatarModeSelection ? at('avatar-mode') : radio).focus();
    refreshAvatarMotion();
  }
  at('avatar-form').addEventListener('change', (event) => {
    if (event.target.name === 'avatar' && !at('custom-choice').disabled)
      at('avatar-mode-field').hidden = at('custom-choice').checked;
  });
  on('upgrade-avatar-mod', async () => {
    const id = packageTarget();
    const revision = gameRevision;
    at('package-state').textContent = 'Preparando o mod com o novo multiplayer e o criador de personagem…';
    const plan = await api.upgradeAvatarMod(id);
    if (revision !== gameRevision) return;
    if (plan) {
      await refreshPackageState();
      if (revision === gameRevision) showInstallPlan(plan);
    } else await refreshPackageState();
  }, 'package-state');
  on('change-game-avatar', async () => {
    const id = packageTarget();
    const config = await api.gameAvatar(id);
    if (config?.kaykitAvatars && game?.id === id) openAvatarDialog(config, id);
  }, 'package-state');
  on('launch-session', async () => {
    if (preparedSession?.avatarSelection && preparedSession.kaykitAvatars) openAvatarDialog(preparedSession);
    else await launchPreparedSession(preparedSession?.choice?.avatar, preparedSession?.choice?.mode);
  }, 'session-status');
  at('cancel-avatar').addEventListener('click', () => at('avatar-dialog').close());
  at('avatar-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const confirm = at('confirm-avatar');
    const gameId = avatarSettingsGame;
    if (confirm.disabled || (!gameId && !preparedSession?.avatarSelection)) return;
    const form = new FormData(event.currentTarget);
    const avatar = form.get('avatar');
    const mode = avatar === 'custom' ? 'forced' : at('avatar-mode-field').hidden ? 'auto' : form.get('avatarMode');
    confirm.disabled = true;
    try {
      if (gameId) {
        const result = await api.gameAvatar(gameId, { avatar, mode });
        if (!result) throw new Error('O pacote deste jogo mudou. Selecione o personagem novamente.');
        if (preparedSession?.id === gameId) preparedSession.choice = result.choice;
        if (game?.id === gameId) at('package-state').textContent = 'Personagem salvo para a próxima sessão neste PC.';
        at('avatar-dialog').close();
      } else await launchPreparedSession(avatar, avatar !== 'custom' && at('avatar-mode-field').hidden ? undefined : mode);
    }
    catch (error) { at('avatar-status').textContent = displayError(error); }
    finally { confirm.disabled = false; }
  });
  on('leave-session', async () => {
    if (await api.leaveSession()) at('runtime-session-status').textContent = 'Aguardando o jogo fechar.';
  }, 'runtime-session-status');
  on('dismiss-session', () => {
    sessionContext = undefined;
    at('active-session').hidden = true;
    at('session-form').hidden = false;
    at('screen-play').hidden = true;
    (at('open-session').hidden ? at('library-title') : at('open-session')).focus();
  });
  on('copy-prepared-address', async () => {
    if (!preparedSession) return;
    await (api.copyInvite ?? api.copySessionAddress)();
    at('session-status').textContent = 'Convite copiado.';
  }, 'session-status');
  on('copy-active-address', async () => {
    await (api.copyInvite ?? api.copySessionAddress)();
    at('session-feedback').textContent = 'Convite copiado.';
  }, 'session-feedback');

  on('copy-session-report', async () => {
    await api.copySessionReport(at('session-report-text').textContent);
    at('session-feedback').textContent = 'Relatório copiado.';
  }, 'session-feedback');

  async function showDiagnostic() {
    at('diagnostic-text').textContent = await api.diagnostic() || 'Nenhum evento registrado.';
  }
  on('refresh-diagnostic', showDiagnostic, 'diagnostic-status');
  let diagnosticGame;
  function setDiagnosticTarget(target) {
    diagnosticGame = target;
    at('diagnostic-game').textContent = target ? 'Jogo em análise · ' + target.name : 'Selecione um jogo na Biblioteca para ver o runtime.';
    at('runtime-diagnostic').disabled = !target;
  }
  function openDiagnostic(target) {
    showScreen('diagnostics');
    setDiagnosticTarget(target);
  }
  on('game-diagnostic', () => openDiagnostic(game), 'diagnostic-status');
  on('session-diagnostic', () => openDiagnostic(sessionContext), 'diagnostic-status');
  at('runtime-diagnostic').addEventListener('click', async () => {
    const target = diagnosticGame;
    if (!target) return;
    at('runtime-diagnostic').disabled = true;
    at('diagnostic-status').textContent = 'Consultando o runtime…';
    try {
      const summary = await api.runtimeDiagnostic(target.id);
      if (diagnosticGame === target && summary) {
        at('diagnostic-text').textContent = summary;
        at('diagnostic-status').textContent = '';
      }
    } catch (error) {
      if (diagnosticGame === target) at('diagnostic-status').textContent = displayError(error);
    } finally {
      if (diagnosticGame === target) at('runtime-diagnostic').disabled = false;
    }
  });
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
  const preferenceFields = ['setting-mode', 'setting-theme', 'setting-provider'];
  for (const id of preferenceFields) {
    at(id).addEventListener('change', () => {
      const status = at(id === 'setting-theme' ? 'appearance-status' : 'settings-status');
      status.textContent = '';
      void savePreferences().then(() => { status.textContent = 'Preferência salva.'; })
        .catch((error) => { status.textContent = displayError(error); });
    });
  }
  at('open-appearance').addEventListener('click', () => {
    at('appearance-dialog').showModal();
    at('setting-theme').focus();
  });
  void api.initialSetup().then(({ preferences, automatic, models }) => {
    saved = preferences;
    at('setting-mode').value = saved.mode;
    at('setting-theme').value = saved.theme;
    at('setting-provider').value = saved.ai === 'claude-account' ? 'claude-api' : saved.ai;
    if (automatic) {
      displayModels(models);
      at('ai-status').textContent = models.length ? 'Ollama configurado automaticamente.' : '';
    }
    renderAiControls();
    applyTheme();
  }).catch(() => { at('settings-status').textContent = 'Não foi possível carregar as preferências.'; })
    .finally(() => { for (const id of preferenceFields) at(id).disabled = false; });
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
    at('settings-network-status').textContent = modes.length === 1 ? modeNames[modes[0]] + ' configurado como rede preferida.'
      : modes.length ? 'ZeroTier e Tailscale detectados. Selecione qual rede usar.'
        : zeroTierMessages[network.zeroTierIssue] ?? 'Nenhum adaptador de VPN com IPv4 foi encontrado. Use os guias abaixo.';
  }, 'settings-network-status');
  async function refreshUsage(update) {
    let usage;
    try { usage = await api.aiUsage(update); }
    catch (error) {
      at('usage-recover').hidden = !displayError(error).includes('consumo local');
      throw error;
    }
    at('usage-recover').hidden = true;
    at('usage-limit').value = usage.limits.daily;
    at('usage-model').value = usage.limits.preferred;
    at('usage-totals').textContent = 'Hoje · ' + usage.calls + ' chamadas · ' + usage.hits + ' reutilizadas localmente · '
      + (usage.calls && usage.calls === usage.partial && !usage.input && !usage.output
        ? 'Totais indisponíveis' : usage.input + ' tokens de entrada · ' + usage.output + ' de saída')
      + (usage.partial ? ' · ' + usage.partial + ' com dados incompletos' : '');
    at('usage-recent').replaceChildren(...usage.recent.map(row => {
      const item = document.createElement('li');
      item.textContent = [row.operation, row.provider, row.model, row.success ? 'Concluída' : 'Falhou', row.ms + ' ms',
        'Entrada ' + (row.input ?? 'n/d'), 'Saída ' + (row.output ?? 'n/d'), 'Cache do provedor ' + (row.cached ?? 'n/d')].join(' · ');
      return item;
    }));
  }
  on('usage-recover', async () => {
    if (await api.recoverUsage()) await refreshUsage();
  }, 'usage-totals');
  on('usage-refresh', () => refreshUsage(), 'usage-totals');
  on('usage-save', async () => {
    if (!at('usage-limit').reportValidity()) return;
    const preferred = at('usage-model').value.trim();
    if (preferred && !/^[\w./:+-]{1,160}$/.test(preferred)) throw new Error('Informe o identificador do modelo sem espaços.');
    await refreshUsage({ daily: at('usage-limit').valueAsNumber, preferred });
    at('usage-totals').textContent += ' · Preferências salvas';
  }, 'usage-totals');

  function showScreen(screen) {
    if (screen === 'settings') void refreshUsage().catch(error => { at('usage-totals').textContent = displayError(error); });
    for (const tab of screens) {
      const active = tab.dataset.screen === screen;
      at('screen-' + tab.dataset.screen).hidden = !active;
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    at('screen-' + screen).querySelector('h1').focus();
    if (screen === 'diagnostics') {
      setDiagnosticTarget(game);
      at('diagnostic-status').textContent = '';
      void showDiagnostic().catch((error) => { at('diagnostic-status').textContent = displayError(error); });
    }
  }
  for (const item of screens) item.addEventListener('click', () => showScreen(item.dataset.screen));
  at('skip-content').addEventListener('click', () => document.querySelector('main:not([hidden]) h1').focus());
})();
