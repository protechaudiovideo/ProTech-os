import "@fontsource/homemade-apple/400.css";
import { useEffect, useRef, useState } from "react";
import SignaturePad from "signature_pad";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function typedToPng(text: string, initials: boolean): string {
  const c = document.createElement("canvas");
  c.width = initials ? 360 : 900; c.height = 220;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#1d2840";
  let size = 92;
  ctx.font = `${size}px 'Homemade Apple', cursive`;
  while (ctx.measureText(text).width > c.width - 40 && size > 24) { size -= 4; ctx.font = `${size}px 'Homemade Apple', cursive`; }
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(text, c.width / 2, c.height / 2 + 10);
  return c.toDataURL("image/png");
}

export function SignatureDialog({ open, onOpenChange, kind, defaultName, onApply }: {
  open: boolean; onOpenChange: (o: boolean) => void; kind: "signature" | "initials"; defaultName: string; onApply: (dataUrl: string, method: "drawn" | "typed") => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);
  const [tab, setTab] = useState("draw");
  const [empty, setEmpty] = useState(true);
  const initials = kind === "initials";
  const suggested = initials ? defaultName.split(/\s+/).filter(Boolean).map((p) => p[0]?.toUpperCase()).join("") : defaultName;
  const [typed, setTyped] = useState(suggested);

  useEffect(() => { if (open) { setTyped(suggested); setEmpty(true); } }, [open, suggested]);

  useEffect(() => {
    if (!open || tab !== "draw") return;
    const t = setTimeout(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ratio = Math.max(window.devicePixelRatio || 1, 1);
      canvas.width = canvas.offsetWidth * ratio;
      canvas.height = canvas.offsetHeight * ratio;
      canvas.getContext("2d")!.scale(ratio, ratio);
      const pad = new SignaturePad(canvas, { penColor: "#1d2840", minWidth: 0.8, maxWidth: 2.6 });
      pad.addEventListener("endStroke", () => setEmpty(pad.isEmpty()));
      padRef.current = pad;
    }, 60);
    return () => { clearTimeout(t); padRef.current?.off(); padRef.current = null; };
  }, [open, tab]);

  const apply = async () => {
    if (tab === "draw") {
      if (!padRef.current || padRef.current.isEmpty()) return;
      onApply(padRef.current.toDataURL("image/png"), "drawn");
    } else {
      if (!typed.trim()) return;
      try { await document.fonts.load("48px 'Homemade Apple'"); } catch { /* font fallback */ }
      onApply(typedToPng(typed.trim(), initials), "typed");
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initials ? "Add your initials" : "Add your signature"}</DialogTitle>
          <DialogDescription>Draw with your finger or mouse, or type it. This is placed on the document — nothing is submitted until you choose Finish Signing.</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="draw" data-testid="tab-draw">Draw</TabsTrigger>
            <TabsTrigger value="type" data-testid="tab-type">Type</TabsTrigger>
          </TabsList>
          <TabsContent value="draw" className="mt-4">
            <div className="relative rounded-lg border bg-white">
              <canvas ref={canvasRef} className="h-48 w-full touch-none rounded-lg" data-testid="canvas-signature" />
              <div className="pointer-events-none absolute inset-x-8 bottom-10 border-b border-dashed border-muted-foreground/40" />
              {empty && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">Sign here</div>}
            </div>
            <div className="mt-2 flex justify-end">
              <Button variant="ghost" size="sm" className="min-h-11 px-4" onClick={() => { padRef.current?.clear(); setEmpty(true); }} data-testid="button-clear-signature">Clear</Button>
            </div>
          </TabsContent>
          <TabsContent value="type" className="mt-4 space-y-3">
            <Label htmlFor="typed-sig">{initials ? "Initials" : "Full name"}</Label>
            <Input id="typed-sig" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={initials ? 6 : 80} data-testid="input-typed-signature" />
            <div className="flex h-32 items-center justify-center overflow-hidden rounded-lg border bg-white px-4">
              <span className="truncate text-4xl text-primary" style={{ fontFamily: "'Homemade Apple', cursive" }}>{typed || " "}</span>
            </div>
          </TabsContent>
        </Tabs>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={apply} disabled={tab === "draw" ? empty : !typed.trim()} data-testid="button-apply-signature">Place on document</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
