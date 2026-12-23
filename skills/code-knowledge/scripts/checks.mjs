// © 2026 Trillo Inc. Proprietary. Licensed for use with Oloom only; see LICENSE.
// checks.mjs - the security checklist of the pre-pass (no AI). Node 18+, zero dependencies.
//
// Each rule is a line pattern for a kind of code that needs a security answer: an outbound call whose URL
// may come from the caller, a file path built from input, a redirect, a raw-HTML write, a deserializer, a
// weak random, a header trusted for identity, a helper that switches tenant or identity, and so on. A hit is
// not a finding: it is a question the inventory must answer for that file (a local issue, "safe" with a
// reason, or a note when the answer depends on the callers). The server warns about every hit left
// unanswered.
//
// Two sources of rules:
//   - CORE_RULES below: general, for any application (ids "core.*");
//   - the knowledge base's own rules (listCodeCheckRules -> a JSON file passed with --rules), for the
//     application's own risky helpers and patterns (ids "app.*").
//
// Rule: { id, title, category, ask, pattern, flags?, langs?: "code" | "config" | "any" | [language],
//         entryOnly?: true (only files with an entry point), paths?: [glob] }

import { patternToRegex } from "./prepass.mjs";

export const CHECKS_VERSION = "checks@0.2";
export const MAX_LINES_PER_RULE = 5;

const CODE = new Set(["java", "kotlin", "scala", "groovy", "python", "javascript", "typescript", "go", "ruby", "php",
  "csharp", "rust", "swift", "objective-c", "dart", "vue", "svelte", "c", "cpp", "shell", "powershell", "html"]);
const CONFIG = new Set(["yaml", "properties", "json", "xml", "toml", "ini", "terraform", "docker"]);
const TEST = /(^|\/)(test|tests|__tests__|spec|specs|testdata|fixtures?)\/|(Test|Tests|Spec|IT)\.\w+$|[._-](test|spec)\.\w+$/;
const COMMENT = /^\s*(\/\/|#(?!\[)|\*|\/\*|<!--|--\s)/;

const r = String.raw;

export const CORE_RULES = [
  // --- requests leaving the application -------------------------------------------------------------
  { id: "core.outbound-url", category: "ssrf", title: "Outbound call with a URL that is not a literal",
    ask: "Can the caller choose the URL or host (directly, or through a stored setting)? Is it limited to an allowlist, and are internal addresses (metadata, localhost, private ranges) refused?",
    pattern: r`new URL\(\s*[^"'\s)]|\bURI\.create\(\s*[^"\s)]|HttpRequest\.newBuilder\(\s*[^)\s]|restTemplate\.\w+\(\s*[^"\s)]|webClient[\s\S]*\.uri\(\s*[^"\s)]|\brequests\.(get|post|put|patch|delete|head|request)\(\s*[^'"\s)]|urlopen\(\s*[^'"\s)]|\bhttpx\.\w+\(\s*[^'"\s)]|\bfetch\(\s*[^'"\x60\s)]|\baxios(\.\w+)?\(\s*[^'"\x60\s){]|\bhttp\.(Get|Post|Head)\(\s*[^"\s)]|http\.NewRequest\w*\([^,]*,\s*[^"\s)]|\bcurl_init\(\s*[^'"\s)]|\bfile_get_contents\(\s*\$|Net::HTTP\.(get|post)|URI\.open\(|HttpClient\(\)\.\w+Async\(\s*[^"\s)]`,
    langs: "code" },
  // --- files -------------------------------------------------------------------------------------------
  { id: "core.file-path", category: "path-traversal", title: "File read, write or delete with a path that is not a literal",
    ask: "Can any part of the path come from the caller (a name, an id, an archive entry)? Is it normalized and checked to stay inside the intended folder?",
    pattern: r`new File(InputStream|OutputStream|Reader|Writer)?\(\s*[^"\s)]|\bPaths\.get\(\s*[^"\s)]|\bPath\.of\(\s*[^"\s)]|\bFiles\.(read\w*|write\w*|delete\w*|newInputStream|newOutputStream|copy|move|lines)\(|\bopen\(\s*[^'"\s)]|send_file\(\s*[^'"\s)]|\bsendFile\(\s*[^'"\x60\s)]|\bfs\.(readFile|writeFile|createReadStream|createWriteStream|unlink|rm|appendFile)(Sync)?\(\s*[^'"\x60\s)]|\bos\.(Open|OpenFile|ReadFile|WriteFile|Remove|RemoveAll)\(\s*[^"\s)]|\bFile\.(Open|ReadAll\w*|WriteAll\w*|Delete|OpenRead|OpenWrite)\(\s*[^"\s)]|getNextEntry\(|\bZipEntry\b|\.extractall\(|\bunlink\(\s*\$|\bfopen\(\s*\$`,
    langs: "code" },
  { id: "core.upload", category: "path-traversal", title: "File upload handled here",
    ask: "Are the type and size checked, the stored name generated (not the client's), the file kept outside anything served as code, and access to it limited to its owner?",
    pattern: r`\bMultipartFile\b|@RequestPart\b|request\.files\b|\breq\.files?\b|\bmulter\(|\bIFormFile\b|\.getPart\(|FileUpload\b|UploadFile\b|\$_FILES\b`,
    langs: "code", entryOnly: true },
  // --- redirects and HTML ---------------------------------------------------------------------------
  { id: "core.redirect", category: "redirect", title: "Redirect or link target that is not a literal",
    ask: "Can the caller choose where the user is sent (a return URL, a link in an email)? Is it limited to the application's own origin or an allowlist?",
    pattern: r`sendRedirect\(\s*[^"\s)]|"redirect:"\s*\+|\bRedirectView\(\s*[^"\s)]|\bres\.redirect\(\s*[^'"\x60\s)]|\bredirect\(\s*[^'"\s)]|\bhttp\.Redirect\([^,]*,[^,]*,\s*[^"\s)]|\bRedirect\(\s*[^"\s)]|header\(\s*['"]Location:\s*['"]?\s*\.\s*\$|(LinkBackUrl|returnUrl|return_to|redirectUri|redirect_uri|callbackUrl|next_url)\b`,
    flags: "i", langs: "code" },
  { id: "core.raw-html", category: "output-encoding", title: "HTML written without escaping",
    ask: "Can any part of this HTML come from a user or stored data? Is it escaped or sanitized first?",
    pattern: r`\.innerHTML\s*=|\.outerHTML\s*=|dangerouslySetInnerHTML|\bv-html\b|\|\s*safe\b|\bmark_safe\(|\bMarkup\(|\{\{\{|th:utext|<%-|\.html_safe\b|\braw\(|Html\.Raw\(|document\.write\(|insertAdjacentHTML\(|bypassSecurityTrust\w*\(|autoescape\s*(=\s*)?(false|off)`,
    langs: "code" },
  // --- code that runs code ------------------------------------------------------------------------
  { id: "core.command", category: "injection", title: "Operating-system command run from code",
    ask: "Can any argument come from the caller or stored data? Is a fixed program run with an argument list (no shell), and are arguments checked?",
    pattern: r`Runtime\.getRuntime\(\)\.exec\(|\bnew ProcessBuilder\(|\bsubprocess\.(run|call|Popen|check_output|check_call)\(|\bos\.(system|popen|exec\w*)\(|child_process|\bexecSync\(|\bspawnSync?\(|\bexec\.Command\(|Process\.Start\(|\bshell_exec\(|\bpassthru\(|\bproc_open\(|\bsystem\(\s*[^)]*\$|%x\{|\bIO\.popen\(|shell\s*=\s*True`,
    langs: "code" },
  { id: "core.dynamic-code", category: "dynamic-code", title: "Code, expression or template evaluated at run time",
    ask: "Can the caller or stored data supply the code, expression, template, class name or method name? Is it sandboxed or limited to an allowlist?",
    pattern: r`\beval\(|\bnew Function\(|\bScriptEngine\w*\b|\bGroovyShell\b|\bexec\(\s*[^'"\s)]|\bcompile\(\s*[^'"\s)][^)]*['"]exec['"]|\bvm\.runIn\w+\(|\bClass\.forName\(\s*[^"\s)]|\bgetMethod\(\s*[^"\s)]|\bgetDeclaredMethod\(\s*[^"\s)]|\bSpelExpressionParser\b|\bparseExpression\(\s*[^"\s)]|\bOgnl\b|\bMVEL\b|Velocity\.evaluate\(|render_template_string\(|\.from_string\(|\bTemplate\(\s*[^'"\s)]|__import__\(\s*[^'"\s)]|importlib\.import_module\(\s*[^'"\s)]|\brequire\(\s*[^'"\x60\s)]|\bsend\(\s*params|constantize\b|\bcall_user_func(_array)?\(`,
    langs: "code" },
  { id: "core.deserialize", category: "injection", title: "Deserialization that can create arbitrary types",
    ask: "Can the bytes come from the caller, a queue, a cache or a file others write? Is a safe format or a type allowlist used?",
    pattern: r`\bObjectInputStream\b|\.readObject\(|\bXMLDecoder\b|enableDefaultTyping|activateDefaultTyping|JsonTypeInfo\.Id\.CLASS|\bpickle\.loads?\(|\bcPickle\b|\byaml\.load\((?![^)]*SafeLoader)|\byaml\.unsafe_load\(|\bmarshal\.loads?\(|\bjsonpickle\b|\bunserialize\(|\bBinaryFormatter\b|NetDataContractSerializer|TypeNameHandling\.(All|Auto|Objects)|\bMarshal\.load\(|\bYAML\.load\(|node-serialize|\bXStream\b`,
    langs: "code" },
  { id: "core.xml-parser", category: "injection", title: "XML parsed here",
    ask: "Can the XML come from outside? Are external entities and DTDs turned off for this parser?",
    pattern: r`DocumentBuilderFactory\.newInstance|SAXParserFactory\.newInstance|XMLInputFactory\.new\w*Instance|TransformerFactory\.newInstance|SchemaFactory\.newInstance|\bSAXReader\b|\bSAXBuilder\b|\betree\.(parse|fromstring|XMLParser)\(|minidom\.parse|\bXmlDocument\b|XmlReader\.Create|simplexml_load_\w+\(|libxml_disable_entity_loader|DOMParser\(\)`,
    langs: "code" },
  { id: "core.query-built", category: "injection", title: "Query built from strings",
    ask: "Can any concatenated or formatted part come from the caller (a filter, a sort field, a where clause, a search term)? Are values bound as parameters and names checked against a list?",
    pattern: r`"\s*(SELECT|INSERT|UPDATE|DELETE|MERGE|WITH)\b[^"]*"\s*\+\s*\w|\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b[^"'\x60]*(\$\{|%s|\{\w*\}|"\s*\+)|(execute|executeQuery|executeUpdate|prepareStatement|createQuery|createNativeQuery|queryForList|queryForObject|queryForMap|raw|cursor\.execute|\.Exec|\.Query|\.QueryRow|whereRaw|orderByRaw|selectRaw|extra|RawSQL|FromSqlRaw|ExecuteSqlRaw)\(\s*([^)"'\x60]*\+|f["']|[^)]*\.format\(|[^)]*String\.format\(|[^)]*fmt\.Sprintf\(|[^)]*%\s*\()|whereClause|sortClause|orderClause|\$where\b|\$regex\b|DirContext\b.*\.search\(|\bldap_search\(|\.search_s\(|\bxpath\.(evaluate|compile)\(`,
    flags: "i", langs: "code" },
  // --- identity, tenancy and authorization -------------------------------------------------------------
  { id: "core.identity-from-request", category: "access-control", title: "Tenant, owner, user or role taken from the request (or a cookie read)",
    ask: "Is this value used instead of the authenticated identity, or checked against it? Can a caller name another tenant, owner, user or role here? A cookie is caller-controlled unless it is signed and verified.",
    pattern: r`@CookieValue\(|(getCookies\(\)|req\.cookies|request\.COOKIES|request\.cookies|\$_COOKIE)\b|(getParameter|getHeader|@RequestParam|@PathVariable|@RequestHeader|@RequestBody|request\.(args|form|json|headers|GET|POST|query_params|data)|req\.(body|query|params|headers)|ctx\.(query|params|request\.body)|FormValue|URL\.Query|params\[|\$_(GET|POST|REQUEST))[^\n]*\b(tenant_?id|tenant|org_?id|organization_?id|account_?id|user_?id|id_?of_?user|owner_?id|owner|role|roles|is_?admin|app_?id|schema)\b`,
    flags: "i", langs: "code" },
  { id: "core.header-trust", category: "access-control", title: "Custom or forwarding header read",
    ask: "Is this header trusted for identity, tenant, role, client address or an 'internal call' decision? Can an outside caller send it, or does a gateway always strip and set it?",
    pattern: r`(getHeader|getHeaders|headers\.get|headers\[|header\(|Header\.Get|Headers\[|@RequestHeader\(\s*(value\s*=\s*)?)\s*\(?\s*['"](x-[\w-]+|forwarded|true-client-ip|cf-connecting-ip)['"]`,
    flags: "i", langs: "code" },
  { id: "core.scope-bypass", category: "tenant-isolation", title: "Tenant filter, scope or identity switched off or changed",
    ask: "Who can reach this? Does it check that the caller may act for the other tenant or identity, and is the previous state restored in a finally block?",
    pattern: r`\b(\w*tenantFilter\w*|skip_?tenant\w*|bypass\w*|ignore_?tenant\w*|without_?tenant\w*|all_?tenants|cross_?tenant\w*|no_?tenant\w*|disable_?tenant\w*|unscoped|withoutGlobalScopes?|IgnoreQueryFilters|run_?as\w*|sudo\w*|impersonat\w*|as_?system\w*|system_?context\w*|elevat\w*|switch_?tenant\w*|set_?tenant_?id|setSchema|set_?search_?path|switchSchema|withTenant|forTenant)\b`,
    flags: "i", langs: "code" },
  { id: "core.open-access", category: "access-control", title: "Paths or calls allowed without sign-in, or a permissive default",
    ask: "What exactly is let through without authentication or a role check? Is the list exact (no prefixes or patterns that admit more), and what happens for anything it doesn't recognize?",
    pattern: r`permitAll\(\)|@PermitAll\b|AllowAnonymous|\bAllowAny\b|permission_classes\s*=\s*\[\s*\]|authentication_classes\s*=\s*\[\s*\]|skip_before_action\s*:authenticate|web\.ignoring\(|excludePathPatterns\(|\b(unguarded|public|anonymous|open|whitelist|allowlist|skip_?auth|no_?auth)\w*(Paths|Urls|Routes|Endpoints|List|Patterns)\b|@csrf_exempt|login_not_required|@public\b`,
    flags: "i", langs: "any" },
  { id: "core.guard-default", category: "access-control", title: "Early allow in a guard, filter or policy",
    ask: "For each early allow here: which callers, token kinds, classes, paths or modes does it let through without the check, and is that set intended? What happens for something it doesn't recognize (an unknown class, role, resource or a missing setting), and when enforcement is turned off?",
    pattern: r`return\s+(true|null|Optional\.empty\(\)|Result\.success\w*\(|ALLOW\w*|Decision\.(ALLOW|PERMIT)\w*|AccessDecision\.\w*GRANT\w*|chain\.doFilter)\b|\bisInternal\w*\(|\binternal\w*(Caller|Request)\b|\bshadow\w*|\b(enforce|enabled|strict)\w*\s*=\s*(false|False)\b|\bdefault\s*->\s*true|NOT_SCOPED|\bunknown\w*\s*->\s*(true|allow)`,
    flags: "i", langs: "code",
    paths: ["*Guard*", "*Gate*", "*Filter*", "*Interceptor*", "*Authoriz*", "*Policy*", "*Permission*", "*AccessControl*",
            "*SecurityConfig*", "*Middleware*", "*middleware*", "*guard*", "*permission*", "*policy*", "*auth*"] },
  { id: "core.fail-open", category: "access-control", title: "A failure or missing value that may grant access",
    ask: "If the lookup or check fails here (an exception, a null, an unknown value), is access refused?",
    pattern: r`catch\s*\([^)]*\)\s*\{\s*(return\s+(true|null|Optional\.empty\(\))|\}|//)|except(\s+\w+(\s+as\s+\w+)?)?\s*:\s*(pass|return\s+True|return\s+None)|\.orElse\(\s*true\s*\)|default\s*:\s*return\s+true|==\s*null\s*\)\s*(\{\s*)?return\s+true|rescue\s*(=>\s*\w+)?\s*\n?\s*true|getOrDefault\([^)]*,\s*true\)`,
    langs: "code" },
  { id: "core.mass-assignment", category: "mass-assignment", title: "Request body copied onto an object",
    ask: "Can the caller set fields they shouldn't (role, owner, tenant, approved, price, password) this way? Are the writable fields listed?",
    pattern: r`BeanUtils\.copyProperties\(|\bModelMapper\b|objectMapper\.(readValue|convertValue|updateValue|readerForUpdating)\(|@ModelAttribute\b|Object\.assign\(\s*\w+\s*,\s*(req|request|ctx)\.|\.\.\.(req|request)\.body|\*\*(request\.(json|form|data|get_json\(\))|data|payload|params|kwargs)\b|params\.permit!|\$request->all\(\)|\bTryUpdateModel\b|\.update\(\s*(req|request)\.body`,
    langs: "code", entryOnly: true },
  // --- credentials, tokens and sessions ------------------------------------------------------------
  { id: "core.credential-mint", category: "auth-session", title: "Token, session, key, signed URL or access link issued",
    ask: "Is it issued only for the caller themselves, or after checking they own the resource or may act for that user, tenant or app? Is its lifetime and scope limited?",
    pattern: r`\b(generate|create|issue|mint|sign|make|build|new)_?(\w*Token|\w*Jwt|Session|ApiKey|Api_Key|SignedUrl|Signed_Url|PresignedUrl|AccessLink|Access_Link|MagicLink|Link|Credentials?)\s*\(|generate_presigned_url\(|getSignedUrl\(|\bjwt\.sign\(|Jwts\.builder\(|JWT\.create\(|\bimpersonat\w*\(`,
    flags: "i", langs: "code" },
  { id: "core.token-lifecycle", category: "auth-session", title: "One-time token, code or invitation checked or consumed",
    ask: "Is it single-use, expiring, bound to the user and purpose it was issued for, revoked when used or cancelled, and compared in constant time?",
    pattern: r`\b(validate|verify|check|find|get|consume|redeem|accept|use|lookup|load)_?\w*(Reset|Verification|Verify|Invite|Invitation|Magic|Otp|OneTime|One_Time|Activation|Confirm\w*|Recovery|Refresh)_?(Token|Code|Link)?\w*\s*\(`,
    flags: "i", langs: "code" },
  { id: "core.jwt-unverified", category: "auth-session", title: "Token decoded or verified with checks turned off",
    ask: "Is the signature, algorithm, expiry and audience verified before anything in the token is trusted?",
    pattern: r`algorithms\s*=\s*\[?\s*['"]none|['"]alg['"]\s*:\s*['"]none|verify_signature['"]?\s*:\s*False|jwt\.decode\([^)]*verify\s*=\s*False|options\s*=\s*\{[^}]*verify_\w+['"]?\s*:\s*False|ignoreExpiration\s*:\s*true|parseUnsecuredClaims|parseClaimsJwt\(|\bjwt\.decode\(\s*[^,)]+\)|JWT\.decode\(|setSkipSignatureVerification|ValidateLifetime\s*=\s*false|ValidateIssuerSigningKey\s*=\s*false`,
    langs: "code" },
  { id: "core.brute-force", category: "brute-force", title: "Sign-in, code or reset entry point",
    ask: "Are attempts limited (per account and per address), with lockout or delay, and do responses avoid revealing whether an account exists?",
    pattern: r`\b(login|log_in|signin|sign_in|authenticate|verifyOtp|verify_otp|verifyCode|verify_code|resetPassword|reset_password|forgotPassword|forgot_password|sendOtp|send_otp|mfa\w*|twoFactor\w*)\s*\(`,
    flags: "i", langs: "code", entryOnly: true },
  { id: "core.cookie", category: "auth-session", title: "Cookie set here",
    ask: "Does a cookie that carries a session or token have HttpOnly, Secure and SameSite, and a limited lifetime and path?",
    pattern: r`new Cookie\(|ResponseCookie\.from\(|\.addCookie\(|\bset_cookie\(|\bres\.cookie\(|http\.SetCookie\(|Cookies\.Append\(|\bsetcookie\(|cookies\[\s*:\w+\s*\]\s*=`,
    langs: "code" },
  { id: "core.cors-csrf", category: "config", title: "CORS or CSRF setting",
    ask: "Which origins may call with credentials? Is any origin reflected or allowed with credentials, and is CSRF protection turned off for cookie-authenticated requests?",
    pattern: r`Access-Control-Allow-Origin|allowedOrigin\w*\(|setAllowedOrigins|addAllowedOrigin|@CrossOrigin\b|\bcors\(|CORS_ORIGIN_ALLOW_ALL|CORS_ALLOW_ALL_ORIGINS|allow_origins|AllowAnyOrigin|allowCredentials|AllowCredentials|csrf\(\)\.disable|csrf\.disable|csrf\(\s*\w*\s*->\s*\w*\.disable|WTF_CSRF_ENABLED\s*=\s*False|skip_before_action\s*:verify_authenticity_token|protect_from_forgery\s+with:\s*:null_session|IgnoreAntiforgeryToken`,
    langs: "any" },
  // --- secrets, crypto, transport, data exposure ------------------------------------------------
  { id: "core.secret-literal", category: "secrets", title: "Credential-looking value written in the file",
    ask: "Is this a real credential (then name the key in an issue, never the value) or a placeholder or test value?",
    pattern: r`(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|client[_-]?secret|signing[_-]?key)\w*['"]?\s*[:=]\s*['"][^'"\s$\{<]{6,}['"]|-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bxox[baprs]-[\w-]{10,}|\bghp_[A-Za-z0-9]{36}\b|\bsk_live_[A-Za-z0-9]{10,}|AIza[0-9A-Za-z_-]{35}`,
    flags: "i", langs: "any" },
  { id: "core.weak-random", category: "crypto", title: "Non-cryptographic random number",
    ask: "Is it used for anything that must be unguessable (a token, code, password, key, id in a link)? If so, a cryptographic generator is needed.",
    pattern: r`new Random\(|\bjava\.util\.Random\b|Math\.random\(|\brandom\.(random|randint|choice|choices|randrange|getrandbits|sample)\(|"math/rand"|\brand\.(Intn|Int63|Int|Read|Seed)\(|\bmt_rand\(|\brand\(\s*\)|\buniqid\(|RandomStringUtils\.random(Alphanumeric|Alphabetic|Numeric)?\(`,
    langs: "code" },
  { id: "core.weak-crypto", category: "crypto", title: "Weak hash, cipher or mode",
    ask: "What is it protecting? Passwords need a slow password hash; signatures and tokens need SHA-256 or better; encryption needs an authenticated mode with a random IV.",
    pattern: r`MessageDigest\.getInstance\(\s*"(MD5|SHA-?1)"|DigestUtils\.(md5|sha1)\w*\(|\bhashlib\.(md5|sha1)\(|createHash\(\s*['"](md5|sha1)['"]|\bmd5\(|\bsha1\(|"crypto/(md5|sha1|des|rc4)"|Cipher\.getInstance\(\s*"(DES|DESede|RC4|Blowfish|AES"|AES/ECB|[^"]*/ECB/)|AES\.MODE_ECB|\bDES\.new\(|PBEWithMD5|MD5CryptoServiceProvider|SHA1Managed|\bnew IvParameterSpec\(\s*new byte`,
    langs: "code" },
  { id: "core.tls-off", category: "transport", title: "TLS certificate or host checks turned off",
    ask: "Does this code path carry credentials or user data? Certificate and host verification should stay on outside local development.",
    pattern: r`TrustAll\w*|X509TrustManager|checkServerTrusted\([^)]*\)\s*(throws[^{]*)?\{\s*\}|ALLOW_ALL_HOSTNAME_VERIFIER|NoopHostnameVerifier|setHostnameVerifier\(|verify\s*=\s*False|CERT_NONE|check_hostname\s*=\s*False|rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|InsecureSkipVerify\s*:\s*true|ServerCertificateValidationCallback|CURLOPT_SSL_VERIFY(PEER|HOST)\s*,\s*(0|false)|ssl_verify\w*\s*[:=]\s*(false|0)`,
    flags: "i", langs: "any" },
  { id: "core.sensitive-log", category: "data-exposure", title: "Possibly sensitive value logged or returned",
    ask: "Does this log line or response carry a password, token, key, cookie, authorization header or a whole user or request object?",
    pattern: r`(log|logger|LOG|LOGGER|logging|console|print|println|printf|puts|Debug|Trace)\w*\.?\w*\([^\n]*\b(password|passwd|secret|token|api_?key|authorization|cookie|credential|private_?key|ssn|card_?number|cvv|otp)\b`,
    flags: "i", langs: "code" },
  { id: "core.debug-config", category: "config", title: "Debug or management exposure setting",
    ask: "Is this on in production? Debug pages, stack traces in responses and open management endpoints expose internals.",
    pattern: r`\bDEBUG\s*[:=]\s*(True|true|1)\b|management\.endpoints\.web\.exposure\.include\s*[:=]\s*['"]?\*|include:\s*['"]?\*['"]?\s*$|h2\.console\.enabled\s*[:=]\s*true|server\.error\.include-stacktrace\s*[:=]\s*always|app\.debug\s*=\s*True|debug\s*:\s*true|ASPNETCORE_ENVIRONMENT\s*[:=]\s*Development|display_errors\s*[:=]\s*(On|1)`,
    langs: "any" },
];

const LANG_GROUPS = { code: CODE, config: CONFIG };

function langOk(rule, lang) {
  const l = rule.langs || "code";
  if (l === "any") return CODE.has(lang) || CONFIG.has(lang);
  if (Array.isArray(l)) return l.includes(lang);
  return (LANG_GROUPS[l] || CODE).has(lang);
}

const SENSITIVE_LOG = "core.sensitive-log";

/** The rules with the codebase's own logging names (wrappers, audit helpers, logger objects from the logging
 * setup) added to the sensitive-log check, so a secret logged through `AppLog.warn(...)` is found whatever the
 * wrapper is called. Names that aren't plain identifiers are ignored. */
export function withLogNames(rules, names = []) {
  const ok = [...new Set((names || []).filter((n) => /^[A-Za-z_$][\w$]*$/.test(String(n || ""))))];
  if (!ok.length) return rules;
  const alt = ok.map((n) => n.replace(/\$/g, "\\$")).join("|");
  return rules.map((rule) => rule.id !== SENSITIVE_LOG ? rule
    : { ...rule, pattern: rule.pattern.replace("(log|", "(" + alt + "|log|") });
}

/** Compile rules once; a rule whose pattern doesn't compile is reported, not fatal. */
export function compileRules(rules) {
  const out = [], errors = [];
  for (const rule of rules || []) {
    if (!rule || !rule.id || !rule.pattern) { errors.push(`rule ${rule && rule.id || "?"}: needs id and pattern`); continue; }
    try {
      const flags = String(rule.flags || "").replace(/[^ims]/g, "");
      out.push({ ...rule, re: new RegExp(rule.pattern, flags),
                 pathRes: (rule.paths || []).map((p) => patternToRegex(p)).filter(Boolean) });
    } catch (e) {
      errors.push(`rule ${rule.id}: ${e.message}`);
    }
  }
  return { rules: out, errors };
}

/** The checks one file triggers: [{ rule, lines }] (at most MAX_LINES_PER_RULE lines each). Test files, and
 * files of other languages, trigger nothing. hasEntry: the file has an entry point (for entryOnly rules). */
export function runChecks(compiled, path, lang, text, { hasEntry = false } = {}) {
  if (TEST.test(path)) return [];
  const lines = text.split("\n");
  const hits = [];
  for (const rule of compiled) {
    if (!langOk(rule, lang)) continue;
    if (rule.entryOnly && !hasEntry) continue;
    if (rule.pathRes.length && !rule.pathRes.some((re) => re.test(path))) continue;
    const at = [];
    for (let i = 0; i < lines.length && at.length < MAX_LINES_PER_RULE; i++) {
      const ln = lines[i];
      if (ln.length > 2000 || COMMENT.test(ln)) continue;
      rule.re.lastIndex = 0;
      if (rule.re.test(ln)) at.push(i + 1);
    }
    if (at.length) hits.push({ rule: rule.id, lines: at });
  }
  return hits;
}

/** The rule table for the rules that hit: what startCodeScan and the batch files carry. */
export function ruleTable(compiled, usedIds) {
  const used = new Set(usedIds);
  return compiled.filter((r) => used.has(r.id))
    .map((r) => ({ id: r.id, title: r.title, category: r.category, ask: r.ask }));
}

/** Rules from a listCodeCheckRules result file (raw tool response or its data), active ones only. */
export function appRules(doc) {
  while (doc && typeof doc === "object" && !Array.isArray(doc) && !("rules" in doc) && (doc.result || doc.data)) {
    doc = doc.result || doc.data;
  }
  const list = Array.isArray(doc) ? doc : (doc && doc.rules) || [];
  return list.filter((r) => r && r.active !== false).map((r) => ({
    id: r.id, title: r.title, category: r.category || "other", ask: r.ask || "", pattern: r.pattern,
    flags: r.flags || "", langs: Array.isArray(r.languages) && r.languages.length ? r.languages : "any",
    paths: Array.isArray(r.paths) ? r.paths : [], entryOnly: !!r.entryOnly,
  }));
}
