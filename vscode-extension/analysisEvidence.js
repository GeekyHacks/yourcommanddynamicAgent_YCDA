const ROOT_MANIFESTS = new Set([
    "composer.json", "package.json", "pyproject.toml", "requirements.txt",
    "cargo.toml", "go.mod", "pom.xml", "build.gradle", "build.gradle.kts",
    "gemfile", "mix.exs", "pubspec.yaml",
]);
const ANALYSIS_REPORT_PATH = "ycda-analysis/project-summary.md";

function manifestNamesInPattern(pattern) {
    const normalized = pattern.toLowerCase();
    return [...ROOT_MANIFESTS].filter((name) => normalized.includes(name));
}

function isRootManifest(filePath) {
    return !filePath.includes("/") && ROOT_MANIFESTS.has(filePath.toLowerCase());
}

function categoryForPath(filePath) {
    const normalized = filePath.toLowerCase().replace(/\\/g, "/");
    if (isRootManifest(normalized)) {
        return "manifest";
    }
    if (/(^|\/)(architecture|adr|design)(\/|[-_.])/i.test(normalized)) {
        return "architecture";
    }
    if (/(^|\/)(how-to|howto|workflow|workflows|runbook|operations?|tutorials?|guides?)(\/|[-_.])/i.test(normalized)) {
        return "workflow";
    }
    if (/\.(php|js|jsx|ts|tsx|vue|py|go|rs|java|cs|rb|ex|exs|kt|swift)$/i.test(normalized) &&
            !/(^|\/)(tests?|specs?)(\/|[-_.])/.test(normalized)) {
        return "code";
    }
}

function categoryForPattern(pattern) {
    const normalized = pattern.toLowerCase().replace(/\\/g, "/");
    if (/composer\.json|package\.json|pyproject\.toml|requirements\.txt|cargo\.toml|go\.mod|pom\.xml|gemfile/.test(normalized)) {
        return "manifest";
    }
    if (/architecture|adr|design/.test(normalized)) {
        return "architecture";
    }
    if (/how-?to|workflow|runbook|operations?|tutorial|guides?/.test(normalized)) {
        return "workflow";
    }
    if (/\.(php|js|jsx|ts|tsx|vue|py|go|rs|java|cs|rb|ex|exs|kt|swift)/.test(normalized)) {
        return "code";
    }
}

function validateAnalysisEvidence(evidence, content) {
    const requiredReads = [
        [...evidence.reads].some((filePath) => filePath.toLowerCase() === "readme.md"),
    ];
    if (requiredReads.some((read) => !read)) {
        return "Read and approve the root README and at least one existing root dependency manifest before creating the report.";
    }
    if ([...ROOT_MANIFESTS].some((name) => !evidence.manifestSearches.has(name))) {
        return "List all supported root dependency manifest patterns before creating the report.";
    }
    if (![...evidence.listed].filter(isRootManifest).every((filePath) =>
        evidence.reads.has(filePath))) {
        const unread = [...evidence.listed].filter((filePath) =>
            isRootManifest(filePath) && !evidence.reads.has(filePath));
        return `Read every listed root dependency manifest before creating the report: ${unread.join(", ")}.`;
    }
    for (const category of ["architecture", "workflow", "code"]) {
        if (!evidence.searches.has(category)) {
            return `List project ${category === "manifest" ? "root dependency manifest" : category} files before creating the report.`;
        }
        const candidates = [...evidence.listed].filter((filePath) =>
            categoryForPath(filePath) === category);
        const unread = candidates.length && !candidates.some((filePath) => evidence.reads.has(filePath))
            ? candidates
            : [];
        if (unread.length) {
            return `Read at least one listed ${category} source before creating the report.`;
        }
    }
    const requiredHeadings = [
        /^#{1,3}\s+Purpose\b/im,
        /^#{1,3}\s+Technology stack\b/im,
        /^#{1,3}\s+Core workflows\b/im,
        /^#{1,3}\s+Evidence status\b/im,
        /^#{1,3}\s+Sources inspected\b/im,
        /^#{1,3}\s+Limitations\b/im,
    ];
    if (requiredHeadings.some((heading) => !heading.test(content))) {
        return "The report must include Purpose, Technology stack, Core workflows, Evidence status, Sources inspected, and Limitations sections.";
    }
    const links = [...content.matchAll(/\[[^\]]+\]\(\.\.\/([^)#]+)(?:#[^)]+)?\)/g)]
        .map((match) => match[1]);
    if (!links.length ||
            !/\bdocumented\b/i.test(content) ||
            !/\bverified in inspected code\b/i.test(content) ||
            !/\bnot verified\b|\bunverified\b/i.test(content)) {
        return "The report must include relative source links and distinguish documented, verified-in-code, and unverified claims.";
    }
    const sourceReads = [...evidence.reads].filter((filePath) => filePath !== ANALYSIS_REPORT_PATH);
    if (sourceReads.some((filePath) => !links.includes(filePath)) ||
            links.some((filePath) => !sourceReads.includes(filePath))) {
        return "Link every source you read, and only sources YCDA actually read, using paths relative to the report.";
    }
}

module.exports = {
    categoryForPath,
    categoryForPattern,
    isRootManifest,
    manifestNamesInPattern,
    validateAnalysisEvidence,
};
