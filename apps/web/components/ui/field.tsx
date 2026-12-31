import { useId } from "react";
import type {
  ComponentPropsWithRef, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes,
} from "react";
import { cx } from "@/lib/classes.ts";
import { AlertIcon, CheckIcon, ChevronIcon } from "./icons.tsx";

/** What ties an input to its label, its help and its error. Spread it into the input. */
export type FieldControl = {
  id: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
};

type FieldProps = {
  label: string;
  help?: ReactNode;
  /** Says what is wrong and how to fix it. Null while everything is fine. */
  error?: string | null | undefined;
  className?: string;
  children: (control: FieldControl) => ReactNode;
};

/**
 *   <Field label="Minimum pool" help="…" error={errors.minPool}>
 *     {(control) => <Input {...control} inputMode="decimal" suffix="ETH" />}
 *   </Field>
 */
export function Field({ label, help, error = null, className, children }: FieldProps) {
  const id = useId();
  const helpId = help === undefined ? null : `${id}-help`;
  const errorId = error === null ? null : `${id}-error`;
  const control: FieldControl = {
    id,
    "aria-describedby": cx(errorId, helpId) || undefined,
    "aria-invalid": errorId === null ? undefined : true,
  };
  return (
    <div className={cx("grid grid-cols-1 gap-2", className)}>
      <label className="font-medium" htmlFor={id}>
        {label}
      </label>
      {children(control)}
      <FieldError id={errorId}>{error}</FieldError>
      {helpId !== null && (
        // It can name a token, and a stranger's symbol can be longer than a line on a phone.
        <p className="max-w-measure text-15 wrap-anywhere text-muted" id={helpId}>
          {help}
        </p>
      )}
    </div>
  );
}

function FieldError({ id, children }: { id: string | null; children: string | null }) {
  if (id === null) return null;
  return (
    <p className="flex max-w-measure gap-2 text-15 font-medium text-danger" id={id}>
      <AlertIcon className="mt-0.5 size-4" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

/** After a failed check, sends the reader to the first field that needs attention. */
export function focusFirstError(form: HTMLElement): void {
  form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}

const CONTROL =
  "min-h-11 w-full min-w-0 rounded-control border border-line-strong bg-surface px-3 py-2 text-17 text-ink placeholder:text-muted aria-invalid:border-danger";

type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  /** What the number counts, for example `ETH`. */
  suffix?: string;
  /** For addresses and hashes. */
  isMono?: boolean;
  ref?: ComponentPropsWithRef<"input">["ref"];
};

export function Input({ suffix, isMono = false, className, ...rest }: InputProps) {
  const input = (
    <input
      autoComplete="off"
      {...rest}
      className={cx(CONTROL, isMono && "font-mono text-15", suffix !== undefined && "pr-16", className)}
    />
  );
  if (suffix === undefined) return input;
  return (
    <span className="relative block">
      {input}
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted">
        {suffix}
      </span>
    </span>
  );
}

type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { isMono?: boolean };

export function Textarea({ isMono = false, className, ...rest }: TextareaProps) {
  return <textarea rows={5} {...rest} className={cx(CONTROL, isMono && "font-mono text-15", className)} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative block">
      <select {...rest} className={cx(CONTROL, "appearance-none pr-10", className)}>
        {children}
      </select>
      <ChevronIcon className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" />
    </span>
  );
}

export function FileInput(props: Omit<ComponentPropsWithRef<"input">, "type" | "className">) {
  return (
    <input
      {...props}
      className="min-h-11 w-full min-w-0 text-15 text-muted file:mr-4 file:min-h-11 file:cursor-pointer file:rounded-control file:border file:border-solid file:border-line-strong file:bg-surface file:px-4 file:font-medium file:text-ink hover:file:border-leaf hover:file:text-leaf"
      type="file"
    />
  );
}

/** The browser's own boxes have greys that aren't in the palette. */
const BOX = "size-5 appearance-none border border-line-strong bg-surface aria-invalid:border-danger";

type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  children: ReactNode;
  error?: string | null | undefined;
};

export function Checkbox({ children, error = null, className, ...rest }: CheckboxProps) {
  const errorId = `${useId()}-error`;
  return (
    <div className={cx("grid gap-2", className)}>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
        <span className="relative mt-[3px] size-5 shrink-0">
          <input
            {...rest}
            aria-describedby={error === null ? undefined : errorId}
            aria-invalid={error === null ? undefined : true}
            className={cx(BOX, "peer block rounded-control checked:border-leaf checked:bg-leaf")}
            type="checkbox"
          />
          <CheckIcon className="pointer-events-none absolute inset-0 hidden text-on-leaf peer-checked:block" />
        </span>
        <span className="max-w-measure">{children}</span>
      </label>
      <FieldError id={error === null ? null : errorId}>{error}</FieldError>
    </div>
  );
}

export type Choice<Value extends string> = { value: Value; label: string; description?: ReactNode };

type RadioGroupProps<Value extends string> = {
  legend: string;
  help?: ReactNode;
  name: string;
  choices: readonly Choice<Value>[];
  value: Value | null;
  onChange: (value: Value) => void;
  error?: string | null | undefined;
};

/** A few choices that deserve to be compared, one below the other. For many choices use a Select. */
export function RadioGroup<Value extends string>({
  legend, help, name, choices, value, onChange, error = null,
}: RadioGroupProps<Value>) {
  const id = useId();
  const helpId = help === undefined ? null : `${id}-help`;
  const errorId = error === null ? null : `${id}-error`;
  return (
    <fieldset aria-describedby={cx(errorId, helpId) || undefined} className="grid gap-2">
      <legend className="mb-2 font-medium">{legend}</legend>
      {helpId !== null && (
        <p className="max-w-measure text-15 text-muted" id={helpId}>
          {help}
        </p>
      )}
      <div className="divide-y divide-line border-y border-line">
        {choices.map((choice) => (
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-3" key={choice.value}>
            <input
              aria-invalid={error === null ? undefined : true}
              checked={choice.value === value}
              className={cx(BOX, "mt-[3px] shrink-0 rounded-full checked:border-[6px] checked:border-leaf")}
              name={name}
              onChange={() => {
                onChange(choice.value);
              }}
              type="radio"
              value={choice.value}
            />
            <span className="grid gap-1">
              <span className="font-medium">{choice.label}</span>
              {choice.description !== undefined && <span className="max-w-measure text-15 text-muted">{choice.description}</span>}
            </span>
          </label>
        ))}
      </div>
      <FieldError id={errorId}>{error}</FieldError>
    </fieldset>
  );
}
