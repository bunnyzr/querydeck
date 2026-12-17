import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, Eye, EyeOff, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/api/client";
import type { Connection, ConnectionInput, Credentials, SourceType } from "@/api/types";
import { SOURCE_META, SOURCE_TYPES } from "@/lib/query";
import { forgetConnection } from "@/lib/query-actions";
import { cn } from "@/lib/cn";
import { toast } from "@/stores/toast";
import { Button, IconButton } from "@/components/ui/button";
import { Dialog, ConfirmDialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select } from "@/components/ui/input";
import { SourceIcon } from "@/components/common/source-icon";

type SSLMode = "prefer" | "disable" | "require" | "verify-full";
type ESAuth = "basic" | "apiKey";

interface FormState {
  name: string;
  type: SourceType;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  apiKey: string;
  token: string;
  esAuth: ESAuth;
  sslMode: SSLMode;
  tls: boolean;
  tlsSkipVerify: boolean;
  redisDb: string;
  authSource: string;
  replicaSet: string;
  directConnection: boolean;
}

function defaultForm(type: SourceType): FormState {
  return {
    name: "",
    type,
    host: "127.0.0.1",
    port: String(SOURCE_META[type].defaultPort),
    database: "",
    username: "",
    password: "",
    apiKey: "",
    token: "",
    esAuth: "basic",
    sslMode: "prefer",
    tls: false,
    tlsSkipVerify: false,
    redisDb: "0",
    authSource: "",
    replicaSet: "",
    directConnection: false,
  };
}

function formFromConnection(connection: Connection): FormState {
  const options = connection.options ?? {};
  const sslMode = options.sslMode;
  const esAuth: ESAuth = connection.hasApiKey ? "apiKey" : "basic";

  return {
    name: connection.name,
    type: connection.type,
    host: connection.host,
    port: String(connection.port),
    database: connection.database,
    username: connection.username,
    password: "",
    apiKey: "",
    token: "",
    esAuth,
    sslMode:
      sslMode === "disable" || sslMode === "require" || sslMode === "verify-full"
        ? sslMode
        : "prefer",
    tls: options.tls === true,
    tlsSkipVerify: options.tlsSkipVerify === true,
    redisDb: typeof options.db === "number" ? String(options.db) : "0",
    authSource: typeof options.authSource === "string" ? options.authSource : "",
    replicaSet: typeof options.replicaSet === "string" ? options.replicaSet : "",
    directConnection: options.directConnection === true,
  };
}

function buildOptions(form: FormState): Record<string, unknown> {
  const meta = SOURCE_META[form.type];
  const options: Record<string, unknown> = {};

  if (meta.tls === "sslMode") {
    options.sslMode = form.sslMode;
  }

  if (meta.tls === "toggle") {
    options.tls = form.tls;
    if (form.tls && form.tlsSkipVerify) {
      options.tlsSkipVerify = true;
    }
  }

  if (form.type === "redis") {
    options.db = Number(form.redisDb || "0");
  }

  if (form.type === "mongodb") {
    if (form.authSource.trim()) options.authSource = form.authSource.trim();
    if (form.replicaSet.trim()) options.replicaSet = form.replicaSet.trim();
    if (form.directConnection) options.directConnection = true;
  }

  return options;
}

function buildCredentials(
  form: FormState,
  connection: Connection | null,
  clearSecret: boolean,
): { credentials?: Credentials; error?: string } {
  const storedAuth: ESAuth | null = connection
    ? connection.hasApiKey
      ? "apiKey"
      : connection.hasPassword
        ? "basic"
        : null
    : null;

  if (form.type === "elasticsearch") {
    if (form.esAuth === "apiKey") {
      if (form.apiKey) {
        return { credentials: { apiKey: form.apiKey } };
      }
      if (connection && storedAuth && storedAuth !== "apiKey") {
        return { error: "Enter an API key to switch from password authentication." };
      }
      if (clearSecret && storedAuth === "apiKey") {
        return { credentials: {} };
      }
      return {};
    }

    if (form.password) {
      return { credentials: { password: form.password } };
    }
    if (connection && storedAuth && storedAuth !== "basic") {
      return { error: "Enter a password to switch from API key authentication." };
    }
    if (clearSecret && storedAuth === "basic") {
      return { credentials: {} };
    }
    return {};
  }

  if (form.type === "qdrant" || form.type === "weaviate") {
    if (form.apiKey) {
      return { credentials: { apiKey: form.apiKey } };
    }
    return clearSecret ? { credentials: {} } : {};
  }

  if (form.type === "milvus") {
    if (form.token) {
      return { credentials: { token: form.token } };
    }
    return clearSecret ? { credentials: {} } : {};
  }

  if (form.password) {
    return { credentials: { password: form.password } };
  }
  return clearSecret ? { credentials: {} } : {};
}

function SecretField({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
  footer,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  hint?: string;
  footer?: ReactNode;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="space-y-1">
      <Field label={label} htmlFor={id} hint={hint}>
        <div className="relative">
          <Input
            id={id}
            name={id}
            type={visible ? "text" : "password"}
            autoComplete="new-password"
            className="pr-9"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
          />
          <div className="absolute right-1 top-1/2 -translate-y-1/2">
            <IconButton
              label={visible ? "Hide value" : "Show value"}
              size="xs"
              type="button"
              onClick={() => setVisible((current) => !current)}
            >
              {visible ? (
                <EyeOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" aria-hidden="true" />
              )}
            </IconButton>
          </div>
        </div>
      </Field>
      {footer}
    </div>
  );
}

interface ConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection?: Connection | null;
  defaultType?: SourceType;
  onSaved?: (connection: Connection) => void;
  onDeleted?: (connection: Connection) => void;
}

export function ConnectionDialog({
  open,
  onOpenChange,
  connection = null,
  defaultType = "postgres",
  onSaved,
  onDeleted,
}: ConnectionDialogProps) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(() =>
    connection ? formFromConnection(connection) : defaultForm(defaultType),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs: number;
  } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearSecret, setClearSecret] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const hostRef = useRef<HTMLInputElement>(null);

  const meta = SOURCE_META[form.type];
  const isEditing = Boolean(connection);
  const usernameVisible =
    meta.usesUsername && !(form.type === "elasticsearch" && form.esAuth === "apiKey");
  const credentialLabel =
    meta.secret === "apiKey"
      ? "API key"
      : meta.secret === "token"
        ? "API token"
        : "Password";
  const storedSecret = connection
    ? form.type === "elasticsearch"
      ? form.esAuth === "apiKey"
        ? connection.hasApiKey
        : connection.hasPassword
      : meta.secret === "apiKey"
        ? connection.hasApiKey
        : meta.secret === "token"
          ? connection.hasToken
          : connection.hasPassword
    : false;
  const secretNoun = credentialLabel === "Password" ? "password" : credentialLabel;
  const clearSecretAction =
    isEditing && connection && storedSecret ? (
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            setClearSecret((current) => !current);
            setTestResult(null);
          }}
          className="rounded px-1 py-0.5 text-2xs text-faint hover:bg-raised hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-line)]"
        >
          {clearSecret ? `Keep stored ${secretNoun}` : `Remove stored ${secretNoun}`}
        </button>
      </div>
    ) : null;

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    if (key === "password" || key === "apiKey" || key === "token" || key === "esAuth") {
      setClearSecret(false);
    }
  };

  const selectType = (type: SourceType) => {
    setForm((current) => {
      const oldDefault = String(SOURCE_META[current.type].defaultPort);
      const nextDefault = String(SOURCE_META[type].defaultPort);
      const shouldResetPort = !current.port || current.port === oldDefault;

      return {
        ...defaultForm(type),
        name: current.name,
        host: current.host,
        port: shouldResetPort ? nextDefault : current.port,
        sslMode: "prefer",
      };
    });
    setClearSecret(false);
    setTestResult(null);
  };

  const validate = (): ConnectionInput | null => {
    const errors: Record<string, string> = {};
    const name = form.name.trim();
    const host = form.host.trim();
    const port = Number(form.port);

    if (!name) errors.name = "Connection name is required.";
    if (!host) errors.host = "Host is required.";
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.port = "Port must be between 1 and 65535.";
    }

    const built = buildCredentials(form, connection, clearSecret);
    if (built.error) {
      setError(built.error);
      setFieldErrors(errors);
      return null;
    }

    const storedPasswordRemains =
      isEditing &&
      connection?.hasPassword === true &&
      built.credentials === undefined &&
      !(form.type === "elasticsearch" && form.esAuth === "apiKey");
    if (
      (built.credentials?.password || storedPasswordRemains) &&
      !form.username.trim()
    ) {
      errors.username = "Username is required when a password is set.";
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.name) nameRef.current?.focus();
      else if (errors.host) hostRef.current?.focus();
      return null;
    }

    setError(null);

    const input: ConnectionInput = {
      name,
      type: form.type,
      host,
      port,
      database: form.database.trim(),
      username:
        form.type === "elasticsearch" && form.esAuth === "apiKey"
          ? ""
          : form.username.trim(),
      options: buildOptions(form),
    };

    if (built.credentials) {
      input.credentials = built.credentials;
    }

    return input;
  };

  const handleTest = async () => {
    const input = validate();
    if (!input) {
      return;
    }

    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testConnection({
        ...(isEditing && connection ? { id: connection.id } : {}),
        type: input.type,
        host: input.host,
        port: input.port,
        database: input.database,
        username: input.username,
        credentials: input.credentials,
        options: input.options,
      });
      setTestResult(result);
    } catch (testError) {
      setTestResult({ ok: false, latencyMs: 0, message: errorMessage(testError) });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) {
      return;
    }

    const input = validate();
    if (!input) {
      return;
    }

    setSaving(true);
    try {
      const saved = isEditing && connection
        ? (await api.updateConnection(connection.id, input)).connection
        : (await api.createConnection(input)).connection;

      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      toast.success(isEditing ? "Connection saved." : "Connection created.");
      onSaved?.(saved);
      onOpenChange(false);
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!connection) {
      return;
    }

    setDeleting(true);
    try {
      await api.deleteConnection(connection.id);
      forgetConnection(connection.id);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      toast.success("Connection deleted.");
      setConfirmDelete(false);
      onDeleted?.(connection);
      onOpenChange(false);
    } catch (deleteError) {
      setError(errorMessage(deleteError));
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={isEditing ? "Connection settings" : "New connection"}
        description={
          isEditing
            ? "Update how QueryDeck reaches this data source."
            : "Credentials are encrypted on the server and never returned to the browser."
        }
        width="md"
        dismissible={!saving && !deleting}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleTest()}
              loading={testing}
              disabled={saving}
            >
              Test connection
            </Button>
            <div className="flex-1" />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="connection-form"
              variant="primary"
              size="sm"
              loading={saving}
            >
              {isEditing ? "Save connection" : "Create connection"}
            </Button>
          </>
        }
      >
        <form id="connection-form" noValidate onSubmit={(event) => void handleSubmit(event)}>
          <div className="space-y-4">
            {error ? (
              <div
                role="alert"
                className="rounded-md border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-xs leading-relaxed text-danger"
              >
                {error}
              </div>
            ) : null}

            {testResult ? (
              <div
                role="status"
                className={cn(
                  "flex items-start gap-2 rounded-md border px-3 py-2 text-xs leading-relaxed",
                  testResult.ok
                    ? "border-[color-mix(in_oklab,var(--success)_30%,transparent)] bg-[var(--success-soft)] text-success"
                    : "border-[color-mix(in_oklab,var(--danger)_30%,transparent)] bg-[var(--danger-soft)] text-danger",
                )}
              >
                {testResult.ok ? (
                  <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1 break-words">
                  {testResult.message}
                  {testResult.ok ? (
                    <span className="ml-1 opacity-80">({testResult.latencyMs} ms)</span>
                  ) : null}
                </span>
              </div>
            ) : null}

            <Field label="Connection name" htmlFor="connection-name" error={fieldErrors.name}>
              <Input
                ref={nameRef}
                id="connection-name"
                name="name"
                autoFocus
                value={form.name}
                onChange={(event) => update("name", event.target.value)}
                placeholder="Production analytics"
              />
            </Field>

            {isEditing ? (
              <div className="flex items-center gap-2 rounded-md border border-line bg-raised px-3 py-2">
                <SourceIcon type={form.type} size="md" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-fg">{meta.label}</p>
                  <p className="text-2xs text-faint">
                    The data source type can’t be changed. Create a new connection instead.
                  </p>
                </div>
              </div>
            ) : (
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted">Data source</p>
                <div
                  role="radiogroup"
                  aria-label="Data source type"
                  className="grid grid-cols-2 gap-1.5"
                >
                  {SOURCE_TYPES.map((type) => {
                    const typeMeta = SOURCE_META[type];
                    const active = form.type === type;
                    return (
                      <label
                        key={type}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 transition-colors duration-100 focus-within:ring-2 focus-within:ring-[var(--accent-line)]",
                          active
                            ? "border-[var(--accent-line)] bg-[var(--accent-soft)]"
                            : "border-line hover:bg-hover",
                        )}
                      >
                        <input
                          type="radio"
                          name="connection-type"
                          value={type}
                          checked={active}
                          onChange={() => selectType(type)}
                          className="sr-only"
                        />
                        <SourceIcon type={type} size="md" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium text-fg">
                            {typeMeta.label}
                          </span>
                          <span className="text-2xs text-faint">
                            port {typeMeta.defaultPort}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-[1fr_100px] gap-2.5">
              <Field label="Host" htmlFor="connection-host" error={fieldErrors.host}>
                <Input
                  ref={hostRef}
                  id="connection-host"
                  name="host"
                  value={form.host}
                  onChange={(event) => update("host", event.target.value)}
                  placeholder="db.internal"
                />
              </Field>
              <Field label="Port" htmlFor="connection-port" error={fieldErrors.port}>
                <Input
                  id="connection-port"
                  name="port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  value={form.port}
                  onChange={(event) => update("port", event.target.value)}
                />
              </Field>
            </div>

            {meta.databaseLabel ? (
              <Field
                label={meta.databaseLabel}
                htmlFor="connection-database"
                hint={
                  form.type === "elasticsearch"
                    ? "Used as a starting point for new query tabs."
                    : undefined
                }
              >
                <Input
                  id="connection-database"
                  name="database"
                  value={form.database}
                  onChange={(event) => update("database", event.target.value)}
                  placeholder={meta.databasePlaceholder}
                />
              </Field>
            ) : null}

            {form.type === "elasticsearch" ? (
              <fieldset>
                <legend className="mb-1.5 text-xs font-medium text-muted">Authentication</legend>
                <div className="flex gap-1">
                  {(["basic", "apiKey"] as const).map((method) => (
                    <button
                      key={method}
                      type="button"
                      aria-pressed={form.esAuth === method}
                      onClick={() => update("esAuth", method)}
                      className={cn(
                        "h-7 rounded-[5px] border px-2.5 text-xs transition-colors duration-100",
                        form.esAuth === method
                          ? "border-[var(--accent-line)] bg-[var(--accent-soft)] text-fg"
                          : "border-line text-muted hover:bg-hover hover:text-fg",
                      )}
                    >
                      {method === "basic" ? "Username & password" : "API key"}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}

            {usernameVisible ? (
              <Field
                label="Username"
                htmlFor="connection-username"
                error={fieldErrors.username}
                hint={
                  form.type === "redis"
                    ? "ACL username, if your server requires one."
                    : form.type === "mongodb"
                      ? "Optional when authentication is disabled."
                      : undefined
                }
              >
                <Input
                  id="connection-username"
                  name="username"
                  autoComplete="off"
                  value={form.username}
                  onChange={(event) => update("username", event.target.value)}
                  placeholder={
                    form.type === "mongodb"
                      ? "app_user"
                      : form.type === "redis"
                        ? "default"
                        : "postgres"
                  }
                />
              </Field>
            ) : null}

            {form.type === "elasticsearch" && form.esAuth === "apiKey" ? (
              <SecretField
                id="connection-apikey"
                label="API key"
                value={form.apiKey}
                onChange={(value) => update("apiKey", value)}
                placeholder={
                  isEditing && storedSecret
                    ? clearSecret
                      ? "Stored API key will be removed"
                      : "Stored key — leave blank to keep"
                    : "Elasticsearch API key"
                }
                hint="Stored encrypted and used as an ApiKey authorization header."
                footer={clearSecretAction}
              />
            ) : meta.secret === "apiKey" ? (
              <SecretField
                id="connection-apikey"
                label="API key"
                value={form.apiKey}
                onChange={(value) => update("apiKey", value)}
                placeholder={
                  isEditing && storedSecret
                    ? clearSecret
                      ? "Stored API key will be removed"
                      : "Stored key — leave blank to keep"
                    : "Optional API key"
                }
                hint="Stored encrypted and never returned to the browser."
                footer={clearSecretAction}
              />
            ) : meta.secret === "token" ? (
              <SecretField
                id="connection-token"
                label="API token"
                value={form.token}
                onChange={(value) => update("token", value)}
                placeholder={
                  isEditing && storedSecret
                    ? clearSecret
                      ? "Stored token will be removed"
                      : "Stored token — leave blank to keep"
                    : "Optional API token"
                }
                hint="Used as a Bearer token. Stored encrypted on the server."
                footer={clearSecretAction}
              />
            ) : (
              <SecretField
                id="connection-password"
                label={credentialLabel}
                value={form.password}
                onChange={(value) => update("password", value)}
                placeholder={
                  isEditing && storedSecret
                    ? clearSecret
                      ? `Stored ${secretNoun} will be removed`
                      : "Stored password — leave blank to keep"
                    : "Password (optional)"
                }
                hint="Stored encrypted with AES-256-GCM on the server."
                footer={clearSecretAction}
              />
            )}

            <div className="space-y-3 border-t border-line pt-4">
              <p className="text-xs font-semibold text-fg">Connection options</p>

              {meta.tls === "sslMode" ? (
                <Field
                  label="TLS mode"
                  htmlFor="connection-ssl"
                  hint="Prefer uses TLS when the server supports it."
                >
                  <Select
                    id="connection-ssl"
                    value={form.sslMode}
                    onChange={(event) => update("sslMode", event.target.value as SSLMode)}
                  >
                    <option value="prefer">Prefer TLS</option>
                    <option value="disable">Disable TLS</option>
                    <option value="require">Require encryption</option>
                    <option value="verify-full">Verify full certificate</option>
                  </Select>
                </Field>
              ) : null}

              {form.type === "redis" ? (
                <Field label="Database index" htmlFor="connection-redis-db">
                  <Input
                    id="connection-redis-db"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={15}
                    value={form.redisDb}
                    onChange={(event) => update("redisDb", event.target.value)}
                  />
                </Field>
              ) : null}

              {form.type === "mongodb" ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field label="Auth database" htmlFor="connection-auth-source">
                      <Input
                        id="connection-auth-source"
                        value={form.authSource}
                        onChange={(event) => update("authSource", event.target.value)}
                        placeholder="admin"
                      />
                    </Field>
                    <Field label="Replica set" htmlFor="connection-replica-set">
                      <Input
                        id="connection-replica-set"
                        value={form.replicaSet}
                        onChange={(event) => update("replicaSet", event.target.value)}
                        placeholder="rs0"
                      />
                    </Field>
                  </div>
                  <Checkbox
                    label="Direct connection"
                    checked={form.directConnection}
                    onChange={(event) => update("directConnection", event.target.checked)}
                  />
                </>
              ) : null}

              {meta.tls === "toggle" ? (
                <div className="space-y-2.5">
                  <Checkbox
                    label="Use TLS"
                    checked={form.tls}
                    onChange={(event) => update("tls", event.target.checked)}
                  />
                  {form.tls ? (
                    <Checkbox
                      label="Skip certificate verification"
                      hint="Only enable this for a trusted, self-signed certificate."
                      checked={form.tlsSkipVerify}
                      onChange={(event) => update("tlsSkipVerify", event.target.checked)}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>

            {isEditing && connection && connection.canEdit ? (
              <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
                <div>
                  <p className="text-xs font-medium text-fg">Delete connection</p>
                  <p className="text-xs text-faint">
                    Access grants and open tabs for this connection will stop working.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="text-danger hover:border-[color-mix(in_oklab,var(--danger)_40%,transparent)]"
                  icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                  onClick={() => setConfirmDelete(true)}
                  disabled={saving}
                >
                  Delete
                </Button>
              </div>
            ) : null}
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete connection?"
        description={
          connection ? (
            <>
              Delete <strong className="font-medium text-fg">{connection.name}</strong>? Users
              with access will lose it immediately, and stored credentials will be removed.
            </>
          ) : (
            "This connection will be permanently removed."
          )
        }
        confirmLabel="Delete connection"
        loading={deleting}
        onConfirm={() => void handleDelete()}
      />
    </>
  );
}
