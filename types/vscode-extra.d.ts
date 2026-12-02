// Server data reaches the extension untyped, so quick pick items are often `any[]`.
// VS Code's first overload then treats them as strings, and the picked item loses its
// extra fields (id, model, file...). This overload keeps the picked item as `any`.
import 'vscode'

declare module 'vscode' {
  export namespace window {
    export function showQuickPick(
      items: readonly any[] | Thenable<readonly any[]>,
      options?: QuickPickOptions & { canPickMany?: false },
      token?: CancellationToken,
    ): Thenable<any>
  }
}
