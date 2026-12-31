import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ProjectDocument } from "@shared/schema/projects";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fieldLabelClass } from "@/components/ui/kit-styles";
import { projectsFetch } from "@/pages/projects-app/lib/queryClient";

export function DocumentRename({ document, close, saved }: {
  document: Pick<ProjectDocument, 'id' | 'fileName'>;
  close: () => void;
  saved: () => void;
}) {
  const [name, setName] = useState(document.fileName);
  const rename = useMutation({
    mutationFn: async () => {
      const response = await projectsFetch(`/api/project-documents/${document.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: name.trim(), expectedFileName: document.fileName }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message || body?.error || "Could not rename this file. Check the name and try again.");
      }
    },
    onSuccess: saved,
  });
  const valid = name.trim() && name.trim() !== document.fileName;
  return (
    <Dialog open onOpenChange={open => { if (!open && !rename.isPending) close(); }}>
      <DialogContent viewport="dynamic">
        <DialogHeader>
          <DialogTitle>Rename document</DialogTitle>
          <DialogDescription className="break-words">{document.fileName}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (valid && !rename.isPending) rename.mutate(); }}>
          <label className={fieldLabelClass}>Display name
            <Input value={name} maxLength={240} disabled={rename.isPending} onChange={event => { setName(event.target.value); rename.reset(); }} />
          </label>
          {rename.error && <p role="alert" className="break-words text-small text-danger">{rename.error.message}</p>}
          <DialogFooter layout="compact">
            <Button variant="outline" type="button" onClick={close} disabled={rename.isPending}>Cancel</Button>
            <Button type="submit" disabled={!valid || rename.isPending}>{rename.isPending ? "Saving…" : "Save name"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
