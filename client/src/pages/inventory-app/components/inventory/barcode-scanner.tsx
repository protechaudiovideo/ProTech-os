import { LayoutRow } from '@/components/ui/layout-stack';
import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { Html5QrcodeScanner, Html5QrcodeScanType } from "html5-qrcode";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest, inventoryFetch, inventoryUrl } from "@/pages/inventory-app/lib/queryClient";
import {
  ScanLine,
  X,
  Package,
  MapPin,
  ArrowRight,
  Plus,
  Minus,
  Check,
  AlertCircle,
  Keyboard,
} from "lucide-react";
import type { Item, Folder, Location } from "@shared/schema/inventory";

interface BarcodeScannerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface ScanResult {
  item: Item;
  folder: Folder;
  location: Location;
}

export function BarcodeScanner({ open, onOpenChange }: BarcodeScannerProps) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const scannerRef = useRef<Html5QrcodeScanner | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scannedCode, setScannedCode] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState("");
  const [showManualInput, setShowManualInput] = useState(false);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [quantityChange, setQuantityChange] = useState(0);

  const lookupMutation = useMutation({
    mutationFn: async (barcode: string) => {
      const response = await inventoryFetch(`/api/items/barcode/${encodeURIComponent(barcode)}`, {
        credentials: "include",
      });
      if (!response.ok) {
        if (response.status === 404) {
          return null;
        }
        throw new Error("Failed to lookup barcode");
      }
      return response.json() as Promise<ScanResult>;
    },
    onSuccess: (result) => {
      if (result) {
        setScanResult(result);
        setNotFound(false);
      } else {
        setNotFound(true);
        setScanResult(null);
      }
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to lookup barcode",
        variant: "destructive",
      });
    },
  });

  const updateQuantityMutation = useMutation({
    mutationFn: async ({ id, quantity }: { id: string; quantity: number }) => {
      return apiRequest("PATCH", `/api/items/${id}`, { quantity });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      handleClose();
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update quantity",
        variant: "destructive",
      });
    },
  });

  useEffect(() => {
    if (open && !scanning && !scannedCode) {
      const timerId = setTimeout(() => {
        initScanner();
      }, 100);
      return () => clearTimeout(timerId);
    }
  }, [open, scanning, scannedCode]);

  useEffect(() => {
    return () => {
      cleanupScanner();
    };
  }, []);

  const initScanner = () => {
    const container = document.getElementById("barcode-scanner-container");
    if (!container) return;

    try {
      scannerRef.current = new Html5QrcodeScanner(
        "barcode-scanner-container",
        {
          fps: 10,
          qrbox: { width: 250, height: 150 },
          supportedScanTypes: [Html5QrcodeScanType.SCAN_TYPE_CAMERA],
          rememberLastUsedCamera: true,
        },
        false
      );

      scannerRef.current.render(
        (decodedText) => {
          handleScan(decodedText);
        },
        (error) => {
          console.debug("Scan error:", error);
        }
      );

      setScanning(true);
    } catch (error) {
      console.error("Failed to init scanner:", error);
      setShowManualInput(true);
    }
  };

  const cleanupScanner = async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.clear();
      } catch (error) {
        console.debug("Scanner cleanup error:", error);
      }
      scannerRef.current = null;
    }
    setScanning(false);
  };

  const handleScan = async (code: string) => {
    await cleanupScanner();
    setScannedCode(code);
    lookupMutation.mutate(code);
  };

  const handleManualSubmit = () => {
    if (manualCode.trim()) {
      setScannedCode(manualCode.trim());
      lookupMutation.mutate(manualCode.trim());
      setShowManualInput(false);
    }
  };

  const handleClose = () => {
    cleanupScanner();
    setScannedCode(null);
    setManualCode("");
    setScanResult(null);
    setNotFound(false);
    setQuantityChange(0);
    setShowManualInput(false);
    onOpenChange(false);
  };

  const handleViewItem = () => {
    if (scanResult) {
      navigate(`/location/${scanResult.location.id}/${scanResult.folder.id}`);
      handleClose();
    }
  };

  const handleQuickUpdate = () => {
    if (scanResult && quantityChange !== 0) {
      const newQuantity = Math.max(0, (scanResult.item.quantity || 0) + quantityChange);
      updateQuantityMutation.mutate({ id: scanResult.item.id, quantity: newQuantity });
    }
  };

  const handleScanAgain = () => {
    setScannedCode(null);
    setScanResult(null);
    setNotFound(false);
    setQuantityChange(0);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent inset="none" className="max-w-md gap-0 overflow-hidden">
        <DialogHeader className="p-4 pb-2">
          <DialogTitle className="flex items-center gap-2">
            <ScanLine className="w-4 h-4" />
            Barcode Scanner
          </DialogTitle>
        </DialogHeader>

        <div className="p-4 pt-0 space-y-4">
          {!scannedCode && !showManualInput && (
            <>
              <div
                id="barcode-scanner-container"
                className="rounded-md overflow-hidden bg-muted min-h-[280px]"
              />
              <div className="flex justify-center gap-2">
                <Button
                  variant="outline"
                  onClick={() => setShowManualInput(true)}
                  data-testid="button-manual-barcode"
                >
                  <Keyboard className="w-4 h-4 mr-2" />
                  Enter Manually
                </Button>
              </div>
            </>
          )}

          {showManualInput && !scannedCode && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="manual-barcode">Enter Barcode</Label>
                <Input
                  id="manual-barcode"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="Scan or type barcode..."
                  onKeyDown={(e) => e.key === "Enter" && handleManualSubmit()}
                  autoFocus
                  data-testid="input-manual-barcode"
                />
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => setShowManualInput(false)}
                  className="flex-1"
                  data-testid="button-back-to-camera"
                >
                  Back to Camera
                </Button>
                <Button
                  onClick={handleManualSubmit}
                  disabled={!manualCode.trim()}
                  className="flex-1"
                  data-testid="button-lookup-barcode"
                >
                  Lookup
                </Button>
              </div>
            </div>
          )}

          {scannedCode && lookupMutation.isPending && (
            <div className="space-y-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-10" />
            </div>
          )}

          {scannedCode && scanResult && (
            <div className="space-y-4">
              <Card>
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    {scanResult.item.imageUrl ? (
                      <img
                        src={inventoryUrl(scanResult.item.imageUrl)}
                        alt={scanResult.item.name}
                        className="w-16 h-16 rounded-md object-cover"
                      />
                    ) : (
                      <div className="w-16 h-16 rounded-md bg-muted flex items-center justify-center">
                        <Package className="w-8 h-8 text-muted-foreground" />
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="font-medium break-words" data-testid="text-scanned-item-name">
                        {scanResult.item.name}
                      </p>
                      <div className="flex items-center gap-1 text-sm text-muted-foreground">
                        <MapPin className="w-3 h-3" />
                        <span className="truncate">
                          {scanResult.location.name} / {scanResult.folder.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-1">
                        <Badge variant="secondary" className="capitalize">
                          {scanResult.item.category}
                        </Badge>
                        {scanResult.item.category !== "wire" && (
                          <span className="text-sm font-medium">
                            Qty: {scanResult.item.quantity || 0}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {(scanResult.item.category === "device" || scanResult.item.category === "equipment") && (
                    <div className="pt-2 border-t">
                      <Label className="text-sm text-muted-foreground mb-2 block">
                        Quick Quantity Update
                      </Label>
                      <LayoutRow wrap={false}>
                        <Button
                          size="icon"
                          variant="outline"
                          onClick={() => setQuantityChange((q) => q - 1)}
                          aria-label="Decrease quantity"
                          data-testid="button-quantity-decrease"
                        >
                          <Minus className="w-4 h-4" />
                        </Button>
                        <div className="flex-1 text-center">
                          <span className="text-lg font-semibold tabular-nums">
                            {(scanResult.item.quantity || 0) + quantityChange}
                          </span>
                          {quantityChange !== 0 && (
                            <span className={`ml-2 text-sm ${quantityChange > 0 ? "text-green-600" : "text-red-600"}`}>
                              ({quantityChange > 0 ? "+" : ""}{quantityChange})
                            </span>
                          )}
                        </div>
                        <Button
                          size="icon"
                          variant="outline"
                          onClick={() => setQuantityChange((q) => q + 1)}
                          aria-label="Increase quantity"
                          data-testid="button-quantity-increase"
                        >
                          <Plus className="w-4 h-4" />
                        </Button>
                      </LayoutRow>
                    </div>
                  )}
                </CardContent>
              </Card>

              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={handleScanAgain}
                  className="flex-1"
                  data-testid="button-scan-again"
                >
                  Scan Again
                </Button>
                <Button
                  variant="outline"
                  onClick={handleViewItem}
                  className="flex-1"
                  data-testid="button-view-item"
                >
                  View Item
                  <ArrowRight className="w-4 h-4 ml-2" />
                </Button>
              </div>
              {quantityChange !== 0 && (
                <Button
                  onClick={handleQuickUpdate}
                  disabled={updateQuantityMutation.isPending}
                  className="w-full"
                  data-testid="button-update-quantity"
                >
                  <Check className="w-4 h-4 mr-2" />
                  Update Quantity
                </Button>
              )}
            </div>
          )}

          {scannedCode && notFound && (
            <div className="space-y-4">
              <Card>
                <CardContent className="p-6 text-center">
                  <div className="w-12 h-12 rounded-full bg-muted mx-auto flex items-center justify-center mb-3">
                    <AlertCircle className="w-6 h-6 text-muted-foreground" />
                  </div>
                  <p className="font-medium">No item found</p>
                  <p className="text-sm text-muted-foreground mt-1">
                    Barcode: {scannedCode}
                  </p>
                  <p className="text-sm text-muted-foreground mt-2">
                    You can assign this barcode to an existing item from its edit screen.
                  </p>
                </CardContent>
              </Card>
              <Button
                variant="outline"
                onClick={handleScanAgain}
                className="w-full"
                data-testid="button-scan-again-not-found"
              >
                Scan Again
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
