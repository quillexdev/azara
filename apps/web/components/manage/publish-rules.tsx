"use client";

import type { Hex } from "@azara/protocol";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Field, FileInput, focusFirstError } from "@/components/ui/field.tsx";
import { Spinner } from "@/components/ui/icons.tsx";
import { explainError, POLICY_FILE_TEXT } from "@/lib/errors.ts";
import { publishPolicy, readPolicyFile } from "@/lib/policy-form/publish.ts";
import { showToast } from "@/lib/toasts.ts";

/**
 * A contract holds only the hash of its rules. Somebody who has created or changed one without this
 * website hands in the rules themselves here. Before that, nobody can compute an epoch.
 */
export function PublishRules({ hash, onPublished }: { hash: Hex; onPublished: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const publish = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const refuse = (text: string) => {
      setProblem(text);
      requestAnimationFrame(() => { focusFirstError(form); });
    };
    if (isPublishing) return;
    if (file === null) {
      refuse(POLICY_FILE_TEXT.missing);
      return;
    }
    setProblem(null);
    setIsPublishing(true);
    try {
      await publishPolicy(await readPolicyFile(file, hash));
      showToast({ tone: "done", text: "Policy file uploaded" });
      onPublished();
    } catch (error) {
      refuse(explainError(error).text);
    } finally {
      setIsPublishing(false);
    }
  };

  return (
    <form className="grid w-full max-w-reading grid-cols-1 justify-items-start gap-4" noValidate onSubmit={(event) => void publish(event)}>
      <Field
        className="w-full"
        error={problem}
        help="The JSON file with exactly the rules that the contract has the hash of. Everyone can read them afterwards."
        label="Policy file"
      >
        {(control) => (
          <FileInput
            {...control}
            accept=".json,application/json"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setProblem(null);
            }}
          />
        )}
      </Field>
      <Button isLoading={isPublishing} type="submit" variant="secondary">Upload policy file</Button>
      <p aria-live="polite" className="flex max-w-measure gap-2 empty:absolute">
        {isPublishing && (
          <>
            <Spinner className="mt-0.5" />
            Publishing the rules, so that anyone can check them. This can take up to 45 seconds.
          </>
        )}
      </p>
    </form>
  );
}
