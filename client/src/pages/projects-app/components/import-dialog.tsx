import { useState, useCallback } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/pages/projects-app/components/ui/button";
import { Progress } from "@/pages/projects-app/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/pages/projects-app/components/ui/dialog";
import { 
  Upload, 
  FileSpreadsheet, 
  CheckCircle2, 
  XCircle, 
  Loader2,
  X,
  AlertTriangle
} from "lucide-react";
import { useToast } from "@/pages/projects-app/hooks/use-toast";
import { queryClient, projectsFetch } from "@/pages/projects-app/lib/queryClient";
import { Link } from "wouter";

interface ImportResult {
  success: boolean;
  projectsCreated: number;
  itemsCreated: number;
  rowsSkipped: number;
  skippedRows?: { rowNumber: number; reason: string }[];
  unmappedColumns: string[];
  errors: string[];
  projects: { name: string; itemCount: number; id: string }[];
}

interface ImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ImportDialog({ open, onOpenChange }: ImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const { toast } = useToast();

  const importMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      
      const isCSV = file.name.toLowerCase().endsWith(".csv");
      const endpoint = isCSV ? "/api/import/csv" : "/api/import/excel";
      
      const response = await projectsFetch(endpoint, {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || "Import failed");
      }
      
      return response.json() as Promise<ImportResult>;
    },
    onSuccess: (result) => {
      setImportResult(result);
      queryClient.invalidateQueries({ queryKey: ["/api/projects"] });
      result.projects?.forEach((project) => {
        queryClient.invalidateQueries({ queryKey: ["/api/projects", project.id] });
        queryClient.invalidateQueries({ queryKey: ["/api/projects", project.id, "items"] });
      });
      toast({
        title: "Import complete",
        description: `Created ${result.projectsCreated} projects with ${result.itemsCreated} items.`,
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Import failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    
    const droppedFile = e.dataTransfer.files[0];
    const validExtensions = [".xlsx", ".xls", ".csv"];
    const isValid = validExtensions.some(ext => droppedFile?.name.toLowerCase().endsWith(ext));
    
    if (droppedFile && isValid) {
      setFile(droppedFile);
      setImportResult(null);
    } else {
      toast({
        title: "Invalid file",
        description: "Please upload an Excel file (.xlsx, .xls) or CSV file (.csv)",
        variant: "destructive",
      });
    }
  }, [toast]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      setFile(selectedFile);
      setImportResult(null);
    }
  };

  const handleImport = () => {
    if (file) {
      importMutation.mutate(file);
    }
  };

  const handleReset = () => {
    setFile(null);
    setImportResult(null);
  };

  const handleClose = () => {
    handleReset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import Data</DialogTitle>
          <DialogDescription>
            Import your existing materials checklist from Excel or CSV
          </DialogDescription>
        </DialogHeader>

        {!importResult ? (
          <div className="space-y-4">
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`relative flex flex-col items-center justify-center gap-4 p-8 border-2 border-dashed rounded-lg transition-colors ${
                isDragging 
                  ? "border-primary bg-primary/5" 
                  : file 
                    ? "border-green-500 bg-green-500/5" 
                    : "border-border hover:border-primary/50"
              }`}
            >
              {file ? (
                <>
                  <FileSpreadsheet className="h-10 w-10 text-green-500" />
                  <div className="text-center">
                    <p className="font-medium" data-testid="text-file-name">{file.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {(file.size / 1024).toFixed(1)} KB
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleReset}
                    data-testid="button-remove-file"
                  >
                    <X className="h-4 w-4 mr-1" />
                    Remove
                  </Button>
                </>
              ) : (
                <>
                  <Upload className="h-10 w-10 text-muted-foreground" />
                  <div className="text-center">
                    <p className="font-medium">Drag and drop your file here</p>
                    <p className="text-sm text-muted-foreground">
                      or click to browse
                    </p>
                  </div>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleFileSelect}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                    data-testid="input-file-upload"
                  />
                </>
              )}
            </div>

            {importMutation.isPending && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Processing file...
                </div>
                <Progress value={50} className="h-2" />
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={handleClose}>
                Cancel
              </Button>
              <Button
                onClick={handleImport}
                disabled={!file || importMutation.isPending}
                data-testid="button-import"
              >
                {importMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Importing...
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4 mr-2" />
                    Import
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              {importResult.success ? (
                <CheckCircle2 className="h-8 w-8 text-green-500" />
              ) : (
                <XCircle className="h-8 w-8 text-destructive" />
              )}
              <div>
                <p className="font-medium">
                  {importResult.success ? "Import Successful" : "Import Completed with Errors"}
                </p>
                <p className="text-sm text-muted-foreground">
                  {importResult.projectsCreated} projects, {importResult.itemsCreated} items created
                </p>
              </div>
            </div>

            {importResult.projects && importResult.projects.length > 0 && (
              <div className="space-y-2 max-h-40 overflow-auto">
                {importResult.projects.map((project) => (
                  <Link key={project.id} href={`/projects/${project.id}`} onClick={handleClose}>
                    <div className="flex items-center justify-between p-2 rounded-md hover:bg-muted cursor-pointer">
                      <span className="font-medium">{project.name}</span>
                      <span className="text-sm text-muted-foreground">{project.itemCount} items</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}

            {importResult.skippedRows && importResult.skippedRows.length > 0 && (
              <div className="rounded-md border border-yellow-500 p-3">
                <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                  <AlertTriangle className="h-4 w-4 text-yellow-600" />
                  Skipped CSV rows
                </div>
                <ul className="max-h-28 space-y-1 overflow-auto text-sm text-muted-foreground">
                  {importResult.skippedRows.map((skipped, i) => (
                    <li key={`${skipped.rowNumber}-${i}`}>
                      Row {skipped.rowNumber}: {skipped.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={handleReset}>
                Import Another
              </Button>
              <Button onClick={handleClose}>
                Done
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
