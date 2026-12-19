const path = require('node:path');
const { createCommandTool } = require('./commandTool');
const { createAnalysisAuthorization } = require('./analysisAuthorization');
const {
  categoryForPath,
  categoryForPattern,
  isRootManifest,
  manifestNamesInPattern,
  validateAnalysisEvidence,
} = require('./analysisEvidence');

const MAX_FILE_BYTES = 64 * 1024;
const MAX_LISTED_FILES = 100;
const ANALYSIS_REPORT_PATH = 'ycda-analysis/project-summary.md';
const EXCLUDED_GLOBS = '**/{.git,node_modules,.venv,.ycda,vendor,dist,build}/**';
const UNSAFE_DISPLAY = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const INVALID_WINDOWS_SEGMENT =
  /[<>:"|?*]|[ .]$|^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3]) *(?:\.|$)/iu;

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function resolveTarget(vscode, folder, requestedPath) {
  if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
    return { error: 'Provide a non-empty workspace-relative path.' };
  }
  const normalized = requestedPath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (
    UNSAFE_DISPLAY.test(normalized) ||
    normalized.length > 1024 ||
    normalized.startsWith('/') ||
    /^[a-z]:/i.test(normalized) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    return {
      error: 'Path must be relative to the open workspace and cannot traverse directories.',
    };
  }
  if (
    process.platform === 'win32' &&
    segments.some((segment) => INVALID_WINDOWS_SEGMENT.test(segment))
  ) {
    return { error: 'The file path contains an invalid Windows path component.' };
  }
  const uri = vscode.Uri.joinPath(folder.uri, ...segments);
  if (!isWithin(folder.uri.fsPath, uri.fsPath)) {
    return { error: 'Path must be inside the open workspace.' };
  }
  return { uri, relativePath: segments.join('/'), segments };
}

// Config-like files whose names commonly imply deployment credentials.
const SENSITIVE_CONFIG_BASENAMES = new Set([
  'config',
  'configs',
  'configuration',
  'settings',
  'secrets',
  'secret',
  'credentials',
  'credential',
  'deploy',
  'deployment',
  'values',
  'application',
  'appsettings',
  'local',
  'environment',
  'auth',
  'token',
  'tokens',
  'vault',
  'passwords',
  'password',
]);
const SENSITIVE_CONFIG_EXTENSIONS = /\.(?:json|ya?ml|ini|conf|cfg|toml|properties|xml|env)$/i;
const SENSITIVE_NAME_SUFFIXES =
  /(?:^|[._-])(?:secret|secrets|credential|credentials|password|passwd|token|apikey|api-key|private)(?:[._-]|$)/i;

function isSensitiveConfigFile(base) {
  const stem = base.replace(SENSITIVE_CONFIG_EXTENSIONS, '').replace(/^\.+/, '');
  return (
    SENSITIVE_NAME_SUFFIXES.test(stem) ||
    (SENSITIVE_CONFIG_EXTENSIONS.test(base) && SENSITIVE_CONFIG_BASENAMES.has(stem))
  );
}

function isSensitivePath(segments) {
  const lower = segments.map((segment) => segment.toLowerCase());
  const base = lower[lower.length - 1];
  return (
    lower.some((segment) =>
      [
        '.git',
        '.ycda',
        'node_modules',
        '.venv',
        '.ssh',
        '.aws',
        '.azure',
        '.kube',
        '.gnupg',
      ].includes(segment),
    ) ||
    base === '.env' ||
    base.startsWith('.env.') ||
    base.includes('secret') ||
    base.includes('credential') ||
    isSensitiveConfigFile(base) ||
    ['id_rsa', 'id_ed25519'].includes(base) ||
    /\.(pem|key|p12|pfx|p8)$/i.test(base)
  );
}

function validateWrite(vscode, target, content) {
  if (vscode.workspace.isTrusted !== true) {
    return 'Automatic file changes require a trusted workspace.';
  }
  if (target.error) {
    return target.error;
  }
  if (isSensitivePath(target.segments)) {
    return 'YCDA will not change files that appear to contain secrets.';
  }
  if (target.segments.some((segment) => /^\.vscode$|\.code-workspace$/i.test(segment))) {
    return 'YCDA does not automatically change VS Code workspace configuration.';
  }
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    return 'Proposed file content must be text no larger than 64 KiB.';
  }
}

function isNotFound(error) {
  return error && error.code === 'FileNotFound';
}

async function statPath(vscode, folder, target, allowMissing = false) {
  let current = folder.uri;
  for (let index = 0; index < target.segments.length; index += 1) {
    current = vscode.Uri.joinPath(current, target.segments[index]);
    let stat;
    try {
      stat = await vscode.workspace.fs.stat(current);
    } catch (error) {
      if (allowMissing && index === target.segments.length - 1 && isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
    if (stat.type & vscode.FileType.SymbolicLink) {
      return { error: 'Workspace symbolic links are not available to YCDA tools.' };
    }
    const isLast = index === target.segments.length - 1;
    if (!isLast && !(stat.type & vscode.FileType.Directory)) {
      return { error: 'A parent path component is not a directory.' };
    }
    if (isLast) {
      return stat;
    }
  }
  return { error: 'A workspace-relative file path is required.' };
}

function decodeText(bytes) {
  try {
    return { content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch (error) {
    if (error instanceof TypeError) {
      return { error: 'The selected file is not valid UTF-8 text.' };
    }
    throw error;
  }
}

async function readFile(vscode, folder, target, preauthorized = false) {
  if (isSensitivePath(target.segments)) {
    return { ok: false, message: 'YCDA will not share files that appear to contain secrets.' };
  }
  const stat = await statPath(vscode, folder, target);
  if (stat && stat.error) {
    return { ok: false, message: stat.error };
  }
  if (!stat || !(stat.type & vscode.FileType.File)) {
    return { ok: false, message: 'The requested path is not a regular file.' };
  }
  if (stat.size > MAX_FILE_BYTES) {
    return { ok: false, message: "The file exceeds YCDA's 64 KiB sharing limit." };
  }
  if (!preauthorized) {
    const approval = await vscode.window.showWarningMessage(
      `Share ${target.relativePath} with the selected model?`,
      { modal: true, detail: `File size: ${stat.size} bytes.` },
      'Share file',
      'Cancel',
    );
    if (approval !== 'Share file') {
      return { ok: false, message: 'File contents were not shared.' };
    }
  }
  const approvedStat = await statPath(vscode, folder, target);
  if (
    !approvedStat ||
    approvedStat.error ||
    !(approvedStat.type & vscode.FileType.File) ||
    approvedStat.size > MAX_FILE_BYTES
  ) {
    return { ok: false, message: 'The file changed after approval; its contents were not shared.' };
  }
  const document = await vscode.workspace.openTextDocument(target.uri);
  const content = document.getText();
  if (!document.isDirty) {
    const bytes = await vscode.workspace.fs.readFile(target.uri);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      return {
        ok: false,
        message: "The file changed and now exceeds YCDA's 64 KiB sharing limit.",
      };
    }
    const decoded = decodeText(bytes);
    if (decoded.error) {
      return { ok: false, message: decoded.error };
    }
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    return { ok: false, message: "The file changed and now exceeds YCDA's 64 KiB sharing limit." };
  }
  return {
    ok: true,
    action: 'read_file',
    path: target.relativePath,
    content,
  };
}

function createWorkspaceTools(vscode, options = {}) {
  const analysisAuthorization = createAnalysisAuthorization(vscode);
  const approvedReads = new Map();
  const analysisEvidence = {
    reads: new Set(),
    searches: new Set(),
    listed: new Set(),
    manifestSearches: new Set(),
  };
  let analysisReportContent = '';
  const runCommand = createCommandTool(vscode, options.spawnProcess);

  async function listFiles(action, folder, mode) {
    const pattern = action.pattern;
    if (
      typeof pattern !== 'string' ||
      !pattern.trim() ||
      pattern.length > 120 ||
      UNSAFE_DISPLAY.test(pattern) ||
      pattern.startsWith('/') ||
      pattern.includes('\\') ||
      pattern.split('/').some((part) => part === '..' || part === '.')
    ) {
      return {
        ok: false,
        message: 'Use a workspace-relative file glob without directory traversal.',
      };
    }
    const matches = await vscode.workspace.findFiles(
      new vscode.RelativePattern(folder, pattern),
      EXCLUDED_GLOBS,
      MAX_LISTED_FILES,
    );
    const paths = matches
      .map((uri) => path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep).join('/'))
      .filter((relativePath) => relativePath && !isSensitivePath(relativePath.split('/')));
    if (!['analyze', 'request', 'request-plan'].includes(mode)) {
      const approval = await vscode.window.showWarningMessage(
        `Share up to ${MAX_LISTED_FILES} matching file paths with the selected model?`,
        { modal: true, detail: `Pattern: ${pattern}\nMatches: ${paths.length}` },
        'Share paths',
        'Cancel',
      );
      if (approval !== 'Share paths') {
        return { ok: false, message: 'File paths were not shared.' };
      }
    }
    if (mode === 'analyze') {
      const category = categoryForPattern(pattern);
      if (category) {
        analysisEvidence.searches.add(category);
      }
      manifestNamesInPattern(pattern).forEach((name) =>
        analysisEvidence.manifestSearches.add(name),
      );
      paths.forEach((filePath) => analysisEvidence.listed.add(filePath));
    }
    return { ok: true, action: 'list_files', pattern, paths };
  }

  async function shareFile(action, folder, mode) {
    const target = resolveTarget(vscode, folder, action.path);
    if (target.error) {
      return { ok: false, message: target.error };
    }
    const result = await readFile(
      vscode,
      folder,
      target,
      ['analyze', 'request', 'request-plan'].includes(mode),
    );
    if (result.ok) {
      approvedReads.set(target.relativePath, result.content);
      if (mode === 'analyze') {
        analysisEvidence.reads.add(target.relativePath);
      }
    }
    return result;
  }

  async function editFile(action, folder, token) {
    const target = resolveTarget(vscode, folder, action.path);
    const error = validateWrite(vscode, target, action.content);
    if (error) {
      return { ok: false, message: error };
    }
    const previousContent = approvedReads.get(target.relativePath);
    if (previousContent === undefined) {
      return { ok: false, message: 'Read and approve sharing this file before proposing an edit.' };
    }
    const stat = await statPath(vscode, folder, target);
    if (!stat || stat.error || !(stat.type & vscode.FileType.File) || stat.size > MAX_FILE_BYTES) {
      return {
        ok: false,
        message: 'The shared file is no longer available as a supported text file.',
      };
    }
    const document = await vscode.workspace.openTextDocument(target.uri);
    const currentContent = document.getText();
    if (currentContent !== previousContent) {
      return {
        ok: false,
        message: 'The file changed after it was shared; read it again before editing.',
      };
    }
    if (currentContent === action.content) {
      return { ok: true, message: 'No changes were needed.' };
    }
    if (token?.isCancellationRequested) {
      return { ok: false, message: 'The request was cancelled; no edit was applied.' };
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      target.uri,
      new vscode.Range(document.positionAt(0), document.positionAt(currentContent.length)),
      action.content,
    );
    // Re-check immediately before writing to narrow the read/apply window.
    const recheck = await statPath(vscode, folder, target);
    const recheckContent = await (await vscode.workspace.openTextDocument(target.uri)).getText();
    if (
      !recheck ||
      recheck.error ||
      !(recheck.type & vscode.FileType.File) ||
      recheck.size > MAX_FILE_BYTES ||
      recheckContent !== previousContent
    ) {
      return {
        ok: false,
        message: 'The file changed again before the edit could be applied; read it again first.',
      };
    }
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
      return { ok: false, message: 'VS Code could not apply the edit.' };
    }
    approvedReads.set(target.relativePath, action.content);
    if (target.relativePath === ANALYSIS_REPORT_PATH) {
      analysisReportContent = action.content;
    }
    return { ok: true, message: `Updated ${target.relativePath}.` };
  }

  async function createParentDirectories(folder, target) {
    let current = folder.uri;
    for (const segment of target.segments.slice(0, -1)) {
      current = vscode.Uri.joinPath(current, segment);
      try {
        const stat = await vscode.workspace.fs.stat(current);
        if (stat.type & vscode.FileType.SymbolicLink) {
          return 'Workspace symbolic links are not available to YCDA tools.';
        }
        if (!(stat.type & vscode.FileType.Directory)) {
          return 'A parent path component is not a directory.';
        }
      } catch (error) {
        if (!isNotFound(error)) {
          throw error;
        }
        await vscode.workspace.fs.createDirectory(current);
      }
    }
  }

  async function createFile(action, folder, token, mode) {
    const target = resolveTarget(vscode, folder, action.path);
    const error = validateWrite(vscode, target, action.content);
    if (error) {
      return { ok: false, message: error };
    }
    if (mode === 'analyze') {
      if (target.relativePath !== ANALYSIS_REPORT_PATH) {
        return {
          ok: false,
          message: `Analysis mode may only create the designated project analysis report at ${ANALYSIS_REPORT_PATH}.`,
        };
      }
      const evidenceError = validateAnalysisEvidence(analysisEvidence, action.content);
      if (evidenceError) {
        return { ok: false, message: evidenceError };
      }
    }
    const parentError = await createParentDirectories(folder, target);
    if (parentError) {
      return { ok: false, message: parentError };
    }
    const stat = await statPath(vscode, folder, target, true);
    if (stat && stat.error) {
      return { ok: false, message: stat.error };
    }
    if (stat) {
      return {
        ok: false,
        message: 'The target already exists; YCDA will not overwrite it as a new file.',
      };
    }
    if (token?.isCancellationRequested) {
      return { ok: false, message: 'The request was cancelled; no file was created.' };
    }
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(target.uri, { overwrite: false, ignoreIfExists: false });
    edit.insert(target.uri, new vscode.Position(0, 0), action.content);
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
      return { ok: false, message: 'VS Code could not create the file.' };
    }
    if (target.relativePath === ANALYSIS_REPORT_PATH) {
      analysisReportContent = action.content;
    }
    return { ok: true, message: `Created ${target.relativePath}.` };
  }

  async function execute(action, folder, token, mode = 'normal') {
    if (!folder || !folder.uri || !folder.uri.fsPath || folder.uri.scheme !== 'file') {
      return {
        ok: false,
        message: 'Open a local file-backed workspace to use YCDA project tools.',
      };
    }
    if (
      ['analyze', 'request', 'request-plan'].includes(mode) &&
      !analysisAuthorization.allows(folder, token, mode)
    ) {
      return {
        ok: false,
        message:
          'Request is not authorized for this workspace or was cancelled. Start a new request.',
      };
    }
    if (mode === 'request-plan' && !['list_files', 'read_file'].includes(action.action)) {
      return { ok: false, message: 'Plan mode does not change files or run commands.' };
    }
    if (
      mode === 'analyze' &&
      !['list_files', 'read_file', 'create_file', 'edit_file'].includes(action.action)
    ) {
      return {
        ok: false,
        message: 'Analysis mode only lists and reads evidence or creates its designated report.',
      };
    }
    if (mode === 'analyze' && action.action === 'edit_file') {
      if (action.path !== ANALYSIS_REPORT_PATH) {
        return { ok: false, message: 'Analysis mode does not edit project files.' };
      }
      const evidenceError = validateAnalysisEvidence(analysisEvidence, action.content);
      if (evidenceError) {
        return { ok: false, message: evidenceError };
      }
    }
    switch (action.action) {
      case 'list_files':
        return listFiles(action, folder, mode);
      case 'read_file':
        return shareFile(action, folder, mode);
      case 'edit_file':
        return editFile(action, folder, token);
      case 'create_file':
        return createFile(action, folder, token, mode);
      case 'run_command':
        return runCommand(action, folder, mode === 'request', () =>
          analysisAuthorization.allows(folder, token, mode),
        );
      default:
        return { ok: false, message: 'YCDA does not support that action.' };
    }
  }

  function getAnalysisEvidenceStatus() {
    const checklist = {
      rootRead: [...analysisEvidence.reads].some(
        (filePath) => filePath.toLowerCase() === 'readme.md',
      ),
      rootManifestPatterns: analysisEvidence.manifestSearches.size,
      rootManifestsRead: [...analysisEvidence.manifestSearches].every((name) =>
        [...analysisEvidence.reads].some((filePath) => filePath.toLowerCase() === name),
      ),
      architectureSearch: analysisEvidence.searches.has('architecture'),
      workflowSearch: analysisEvidence.searches.has('workflow'),
      codeSearch: analysisEvidence.searches.has('code'),
      reportSections:
        validateAnalysisEvidence(analysisEvidence, analysisReportContent) === undefined,
      sourceLinks:
        analysisReportContent.includes('../') &&
        !validateAnalysisEvidence(analysisEvidence, analysisReportContent),
    };
    const outstanding = [];
    if (!checklist.rootRead) outstanding.push('root-readme');
    if (!checklist.rootManifestPatterns) outstanding.push('root-manifest-patterns');
    if (!checklist.rootManifestsRead) outstanding.push('root-manifests-read');
    if (!checklist.architectureSearch) outstanding.push('architecture-search');
    if (!checklist.workflowSearch) outstanding.push('workflow-search');
    if (!checklist.codeSearch) outstanding.push('code-search');
    if (!checklist.reportSections) outstanding.push('report-validator');
    return {
      readCount: analysisEvidence.reads.size,
      searchCount: analysisEvidence.searches.size,
      listedCount: analysisEvidence.listed.size,
      manifestPatternCount: analysisEvidence.manifestSearches.size,
      checklist,
      outstanding,
    };
  }

  return {
    execute,
    authorizeAnalysis: analysisAuthorization.authorize,
    authorizeRequest: analysisAuthorization.authorizeRequest,
    endAnalysis: analysisAuthorization.end,
    getAnalysisEvidenceStatus,
  };
}

module.exports = { createWorkspaceTools, resolveTarget };
