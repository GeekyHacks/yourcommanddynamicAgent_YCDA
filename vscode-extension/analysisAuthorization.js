function createAnalysisAuthorization(vscode) {
  let root;
  let requestToken;
  let authorizedMode;

  function end() {
    root = undefined;
    requestToken = undefined;
    authorizedMode = undefined;
  }

  function allows(folder, token, mode) {
    return (
      root !== undefined &&
      folder?.uri?.scheme === 'file' &&
      folder.uri.fsPath === root &&
      vscode.workspace.isTrusted === true &&
      (!mode || mode === authorizedMode) &&
      !requestToken?.isCancellationRequested &&
      !token?.isCancellationRequested
    );
  }

  async function authorize(folder, model, token) {
    end();
    if (
      !folder?.uri?.fsPath ||
      folder.uri.scheme !== 'file' ||
      vscode.workspace.isTrusted !== true
    ) {
      return { ok: false, message: 'Analysis requires a trusted, local file-backed workspace.' };
    }
    if (token?.isCancellationRequested) {
      return { ok: false, message: 'Analysis was cancelled before authorization.' };
    }
    const requestedRoot = folder.uri.fsPath;
    const approval = await vscode.window.showWarningMessage(
      'Authorize this YCDA analysis?',
      {
        modal: true,
        detail: [
          `Workspace: ${requestedRoot}`,
          `Model: ${model.name || model.id || 'selected VS Code model'}`,
          'Rough analysis estimate: 2-10 minutes after approval; completion is not guaranteed.',
          'Analysis stops after 10 minutes. Each model attempt has a 90-second deadline, with at most three total attempts per turn for timeouts or recognized connection failures.',
          'Allow sharing permitted project paths and text files, including unsaved editor contents and an existing report, with this model.',
          'Allow creating or updating only ycda-analysis/project-summary.md.',
          'No per-file prompts for this request. Known sensitive paths, symlinks, and outside-workspace paths remain blocked.',
          'No shell commands or source-code edits. Authorization ends with this request.',
        ].join('\n\n'),
      },
      'Approve analysis',
      'Cancel',
    );
    if (
      approval !== 'Approve analysis' ||
      token?.isCancellationRequested ||
      folder.uri.fsPath !== requestedRoot ||
      vscode.workspace.isTrusted !== true
    ) {
      return {
        ok: false,
        message: 'Analysis not authorized; no model request or project analysis was started.',
      };
    }
    root = requestedRoot;
    requestToken = token;
    authorizedMode = 'analyze';
    return { ok: true };
  }

  async function authorizeRequest(folder, model, token, planOnly) {
    end();
    if (
      !folder?.uri?.fsPath ||
      folder.uri.scheme !== 'file' ||
      vscode.workspace.isTrusted !== true ||
      token?.isCancellationRequested
    ) {
      return {
        ok: false,
        message: 'A trusted local workspace is required and the request must not be cancelled.',
      };
    }
    const requestedRoot = folder.uri.fsPath;
    const approval = await vscode.window.showWarningMessage(
      'Authorize this YCDA request?',
      {
        modal: true,
        detail: [
          `Workspace: ${requestedRoot}`,
          `Model: ${model.name || model.id || 'selected VS Code model'}`,
          'Allow sharing permitted project paths and text files, including unsaved editor contents, with this model.',
          planOnly
            ? 'Plan mode cannot change files or run commands.'
            : 'Allow requested file changes and commands without further prompts. Commands can modify files, access the network, and expose sensitive data in their output, which will be shared with the model.',
          'Known sensitive paths, symlinks, and outside-workspace paths remain blocked for file tools. Authorization ends with this request.',
        ].join('\n\n'),
      },
      'Approve request',
      'Cancel',
    );
    if (
      approval !== 'Approve request' ||
      token?.isCancellationRequested ||
      folder.uri.fsPath !== requestedRoot ||
      vscode.workspace.isTrusted !== true
    ) {
      return {
        ok: false,
        message: 'Request not authorized; no model request or project action was started.',
      };
    }
    root = requestedRoot;
    requestToken = token;
    authorizedMode = planOnly ? 'request-plan' : 'request';
    return { ok: true };
  }

  return { authorize, authorizeRequest, allows, end };
}

module.exports = { createAnalysisAuthorization };
