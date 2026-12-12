import { ipcRenderer } from 'electron';

export const workflow = {
  testAiProvider: (provider: string, key?: string) => ipcRenderer.invoke('tandem:workflow.testAiProvider', provider, key),
  removeAiKey: (provider: string) => ipcRenderer.invoke('tandem:workflow.removeAiKey', provider),
  detectAi: () => ipcRenderer.invoke('tandem:workflow.detectAi'),
  draftPilot: (id: string, model: string) => ipcRenderer.invoke('tandem:workflow.draftPilot', id, model),
  createVariant: (id: string, model: string, prompt: string) => ipcRenderer.invoke('tandem:workflow.createVariant', id, model, prompt),
  onVariantProgress: (listener: (stage: string) => void) => {
    ipcRenderer.on('tandem:variant.progress', (_event, stage: string) => listener(stage));
  },
  openCopies: () => ipcRenderer.invoke('tandem:workflow.openCopies'),
  plan: (id?: string, importPackage?: boolean) => ipcRenderer.invoke('tandem:workflow.plan', id, importPackage),
  configureHud: (id: string, options: unknown) => ipcRenderer.invoke('tandem:workflow.configureHud', id, options),
  analyzeNewMod: (id: string) => ipcRenderer.invoke('tandem:workflow.analyzeNewMod', id),
  generateNewMod: (id: string, model: string) => ipcRenderer.invoke('tandem:workflow.generateNewMod', id, model),
  copyModRecipe: (recipe: unknown) => ipcRenderer.invoke('tandem:workflow.copyModRecipe', recipe),
  compileNewMod: (id: string, recipe: string) => ipcRenderer.invoke('tandem:workflow.compileNewMod', id, recipe),
  packageStatus: (id: string) => ipcRenderer.invoke('tandem:workflow.packageStatus', id),
  apply: () => ipcRenderer.invoke('tandem:workflow.apply'),
  restore: (id?: string) => ipcRenderer.invoke('tandem:workflow.restore', id),
  restoreSave: (id: string) => ipcRenderer.invoke('tandem:workflow.restoreSave', id),
  initialSetup: () => ipcRenderer.invoke('tandem:workflow.initialSetup'),
  savePreferences: (value: unknown) => ipcRenderer.invoke('tandem:workflow.savePreferences', value),
  routes: (refresh?: boolean) => ipcRenderer.invoke('tandem:workflow.routes', refresh),
  launchSession: (avatar?: string, avatarMode?: string) => ipcRenderer.invoke('tandem:workflow.launchSession', avatar, avatarMode),
  sessionStatus: () => ipcRenderer.invoke('tandem:workflow.sessionStatus'),
  leaveSession: () => ipcRenderer.invoke('tandem:workflow.leaveSession'),
  sessionPlan: (value: unknown) => ipcRenderer.invoke('tandem:workflow.sessionPlan', value),
  copySessionAddress: () => ipcRenderer.invoke('tandem:workflow.copySessionAddress'),
  runtimeDiagnostic: (id?: string) => ipcRenderer.invoke('tandem:workflow.runtimeDiagnostic', id),
  diagnostic: () => ipcRenderer.invoke('tandem:workflow.diagnostic'),
  copyDiagnostic: () => ipcRenderer.invoke('tandem:workflow.copyDiagnostic'),
};
