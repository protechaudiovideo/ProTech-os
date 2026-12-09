import { inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useState, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/pages/inventory-app/components/ui/dialog";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Upload, FileText, AlertCircle, Check, Download } from "lucide-react";
import { cn } from "@/pages/inventory-app/lib/utils";

interface CSVImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folderId: string;
  folderName: string;
  onSuccess: () => void;
}

interface ImportResult {
  imported: number;
  errors: number;
  errorDetails: { row: number; error: string }[];
}

export function CSVImportModal({
  open,
  onOpenChange,
  folderId,
  folderName,
  onSuccess,
}: CSVImportModalProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile && droppedFile.name.endsWith(".csv")) {
      setFile(droppedFile);
      setError(null);
      setResult(null);
    } else {
      setError("Please upload a CSV file");
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      setFile(selectedFile);
      setError(null);
      setResult(null);
    }
  };

  const handleUpload = async () => {
    if (!file) return;

    setIsUploading(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await inventoryFetch(`/api/folders/${folderId}/import-csv`, {
        method: "POST",
        body: formData,
        credentials: "include",
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Failed to import CSV");
      }

      setResult(data);
      if (data.imported > 0) {
        onSuccess();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import CSV");
    } finally {
      setIsUploading(false);
    }
  };

  const handleClose = () => {
    setFile(null);
    setResult(null);
    setError(null);
    onOpenChange(false);
  };

  const downloadTemplate = () => {
    const headers = ["Name", "Category", "Quantity", "Wire Length (ft)", "Consumable Status", "Barcode", "Tags", "Cost", "Sale Price", "Condition"];
    const exampleRow = ["Example Item", "equipment", "5", "", "", "", "tag1, tag2", "", "", ""];
    const csv = [headers.join(","), exampleRow.join(",")].join("\n");
    
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "inventory-import-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Import CSV</DialogTitle>
          <DialogDescription>
            Import items into "{folderName}" from a CSV file
          </DialogDescription>
        </DialogHeader>

        {!result ? (
          <div className="space-y-4">
            <div
              className={cn(
                "border-2 border-dashed rounded-lg p-8 text-center transition-colors cursor-pointer",
                isDragging ? "border-primary bg-primary/5" : "border-muted-foreground/25",
                file && "border-primary/50 bg-primary/5"
              )}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              data-testid="dropzone-csv-import"
            >
              <input
                type="file"
                ref={fileInputRef}
                accept=".csv"
                onChange={handleFileSelect}
                className="hidden"
                data-testid="input-csv-file"
              />
              
              {file ? (
                <div className="flex flex-col items-center gap-2">
                  <FileText className="w-10 h-10 text-primary" />
                  <p className="font-medium">{file.name}</p>
                  <p className="text-sm text-muted-foreground">
                    Click or drag to replace
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2">
                  <Upload className="w-10 h-10 text-muted-foreground" />
                  <p className="font-medium">Drop your CSV file here</p>
                  <p className="text-sm text-muted-foreground">
                    or click to browse
                  </p>
                </div>
              )}
            </div>

            {error && (
              <div className="flex items-center gap-2 text-destructive text-sm" data-testid="text-import-error">
                <AlertCircle className="w-4 h-4" />
                {error}
              </div>
            )}

            <div className="flex items-center justify-between">
              <Button
                variant="ghost"
                size="sm"
                onClick={downloadTemplate}
                data-testid="button-download-template"
              >
                <Download className="w-4 h-4 mr-2" />
                Download Template
              </Button>

              <Button
                onClick={handleUpload}
                disabled={!file || isUploading}
                data-testid="button-import-csv"
              >
                {isUploading ? "Importing..." : "Import"}
              </Button>
            </div>

            <div className="text-xs text-muted-foreground space-y-1">
              <p>Required column: <strong>Name</strong></p>
              <p>Optional columns: Category, Quantity, Wire Length (ft), Consumable Status, Barcode, Tags, Cost, Sale Price, Condition</p>
              <p>Category options: device, equipment, consumable, wire</p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-4 bg-muted rounded-lg" data-testid="text-import-result">
              <Check className="w-8 h-8 text-green-500" />
              <div>
                <p className="font-medium">
                  {result.imported} item{result.imported !== 1 ? "s" : ""} imported
                </p>
                {result.errors > 0 && (
                  <p className="text-sm text-muted-foreground">
                    {result.errors} row{result.errors !== 1 ? "s" : ""} had errors
                  </p>
                )}
              </div>
            </div>

            {result.errorDetails.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-destructive">Errors:</p>
                <div className="max-h-32 overflow-y-auto space-y-1">
                  {result.errorDetails.map((err, i) => (
                    <p key={i} className="text-xs text-muted-foreground">
                      Row {err.row}: {err.error}
                    </p>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <Button onClick={handleClose} data-testid="button-close-import">
                Done
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
