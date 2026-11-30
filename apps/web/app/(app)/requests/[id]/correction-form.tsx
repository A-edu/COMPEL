"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { surface } from "@/components/app/surface";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { api, ApiError, FALLBACK_ERROR } from "@/lib/api";
import { cn } from "@/lib/utils";
import { FileDrop, fileError, FileRow as ChosenFile } from "../new/file-picker";

const PANEL_TITLE = "text-[17px] leading-6 font-semibold tracking-[-0.01em]";

// The provider's correction of its RoPA entry (Sprint 3 spec §10, US-21):
// offered while the request is under review and undecided. Collapsed to one
// button until the provider chooses to correct, so the screen stays quiet.
// The checks that depend on the RoPA entry run again; the original entry
// stays on record and the position cannot change. On success the page
// reloads into "Under automated review".
export function CorrectionForm({
  requestId,
  onSubmitted,
}: {
  requestId: string;
  onSubmitted: () => void;
}) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const valid = file !== null && error === null;

  function cancel() {
    setOpen(false);
    setFile(null);
    setError(null);
    setApiError(null);
  }

  async function submit() {
    if (!file) return;
    setSubmitting(true);
    setApiError(null);
    const form = new FormData();
    form.append("ropaDocument", file);
    try {
      await api(`/requests/${encodeURIComponent(requestId)}/corrections`, {
        form,
      });
      toast.success("Correction submitted");
      onSubmitted();
    } catch (failure) {
      setSubmitting(false);
      const message =
        failure instanceof ApiError ? failure.message : FALLBACK_ERROR;
      if (failure instanceof ApiError && failure.status === 400) {
        setApiError(message);
        return;
      }
      toast.error(message);
      // Decided or already running again (e.g. from another tab): show it.
      if (failure instanceof ApiError && failure.status === 409) onSubmitted();
    }
  }

  return (
    <Card className={cn(surface, "gap-4 px-6 py-5")}>
      <div className="flex flex-col gap-1.5">
        <h2 className={PANEL_TITLE}>Correct your RoPA entry</h2>
        <p className="text-sm text-muted-foreground">
          If your RoPA entry is wrong, upload a corrected one. The checks that
          depend on it run again. The original stays on record, and your
          position stays as it is.
        </p>
      </div>

      {!open ? (
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          onClick={() => setOpen(true)}
        >
          Upload a corrected entry
        </Button>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) setConfirming(true);
          }}
        >
          <fieldset disabled={submitting} className="contents">
            {apiError && (
              <p role="alert" className="text-sm text-destructive">
                {apiError}
              </p>
            )}
            <Field>
              <FieldLabel htmlFor={inputId}>Corrected RoPA entry</FieldLabel>
              {file ? (
                <ul>
                  <ChosenFile
                    file={file}
                    error={error}
                    onRemove={() => {
                      setFile(null);
                      setError(null);
                    }}
                  />
                </ul>
              ) : (
                <FileDrop
                  id={inputId}
                  onFiles={([chosen]) => {
                    setFile(chosen);
                    setError(fileError(chosen));
                  }}
                />
              )}
            </Field>
            <div className="flex justify-end gap-2 border-t border-hairline pt-4">
              <Button type="button" variant="ghost" onClick={cancel}>
                Cancel
              </Button>
              <Button type="submit" disabled={!valid || submitting}>
                {submitting && <Spinner data-icon="inline-start" />}
                Submit correction
              </Button>
            </div>
          </fieldset>
        </form>
      )}

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Submit this correction?</AlertDialogTitle>
            <AlertDialogDescription>
              The checks that depend on your RoPA entry run again, and the
              request can&apos;t be decided until they finish. The original
              entry stays on record.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void submit()}>
              Submit
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
