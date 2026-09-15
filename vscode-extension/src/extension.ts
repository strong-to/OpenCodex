import * as vscode from 'vscode'
import { ChatViewProvider } from './chatViewProvider'

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ChatViewProvider(context)

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('opencodex.openChat', () => {
      void provider.open()
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('opencodex.clearChat', () => {
      provider.clear()
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('opencodex.pickProvider', () => {
      void provider.pickProvider()
    }),
    vscode.commands.registerCommand('opencodex.useProvider', (id?: string | string[]) => {
      const value = Array.isArray(id) ? id[0] : id
      if (typeof value === 'string' && value) {
        void provider.useProvider(value)
        return
      }
      void provider.pickProvider()
    })
  )

  void provider.open()
}

export function deactivate(): void {}
