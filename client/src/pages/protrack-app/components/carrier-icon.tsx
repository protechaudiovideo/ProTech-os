import { Package, Truck, Box, Plane } from "lucide-react";
import type { Carrier } from "@shared/schema/protrack";

interface CarrierIconProps {
  carrier: Carrier;
  className?: string;
}

const carrierColors: Record<Carrier | "dhl", string> = {
  fedex: "text-purple-600 dark:text-purple-400",
  ups: "text-amber-700 dark:text-amber-500",
  usps: "text-blue-600 dark:text-blue-400",
  dhl: "text-yellow-600 dark:text-yellow-400",
  amazon: "text-orange-600 dark:text-orange-400",
  other: "text-muted-foreground",
};

const carrierLabels: Record<Carrier | "dhl", string> = {
  fedex: "FedEx",
  ups: "UPS",
  usps: "USPS",
  dhl: "DHL",
  amazon: "Amazon",
  other: "Other",
};

export function CarrierIcon({ carrier, className = "" }: CarrierIconProps) {
  const colorClass = carrierColors[carrier] || carrierColors.other;
  const combinedClass = `${colorClass} ${className}`;

  switch (carrier as Carrier | "dhl") {
    case "fedex":
      return <Plane className={combinedClass} aria-label="FedEx" />;
    case "ups":
      return <Truck className={combinedClass} aria-label="UPS" />;
    case "usps":
      return <Package className={combinedClass} aria-label="USPS" />;
    case "dhl":
      return <Box className={combinedClass} aria-label="DHL" />;
    case "amazon":
      return <Package className={combinedClass} aria-label="Amazon" />;
    default:
      return <Package className={combinedClass} aria-label="Package" />;
  }
}

export function getCarrierLabel(carrier: Carrier): string {
  return carrierLabels[carrier] || "Unknown";
}

export function getCarrierColor(carrier: Carrier): string {
  return carrierColors[carrier] || carrierColors.other;
}

// Some older Amazon records store the order (plus an internal split-box suffix)
// in the tracking field. It can open the order but is not a carrier number.
export function amazonOrderNumber(value: string) {
  return /^(\d{3}-\d{7}-\d{7})(?: · [a-f0-9]{12})?$/i.exec(value)?.[1];
}

export function getCarrierTrackingUrl(carrier: Carrier, trackingNumber: string, amazonTrackingUrl?: string | null): string | null {
  switch (carrier as Carrier | "dhl") {
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${trackingNumber}`;
    case "ups":
      return `https://www.ups.com/track?tracknum=${trackingNumber}`;
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${trackingNumber}`;
    case "amazon":
      // If we have a specific tracking URL from email, use it
      if (amazonTrackingUrl) {
        // Decode HTML entities
        let url = amazonTrackingUrl
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"');
        
        // If it's a shiptrack URL, use it directly (it works!)
        if (url.includes('/gp/css/shiptrack/')) {
          return url;
        }
        
        // If it's already a progress-tracker URL, use it
        if (url.includes('/progress-tracker/')) {
          return url;
        }
        
        // Use the URL as-is if it looks like a tracking URL
        if (url.includes('track') || url.includes('ship') || url.includes('order')) {
          return url;
        }
      }
      
      // For TBA tracking numbers (Amazon's own delivery)
      if (trackingNumber.startsWith('TBA')) {
        return `https://track.amazon.com/tracking/${trackingNumber}`;
      }
      
      // For Amazon order numbers (XXX-XXXXXXX-XXXXXXX format), open a
      // same-origin handoff first. A direct Amazon URL can be claimed by the
      // Amazon Shopping app's universal link instead of staying in a browser.
      // Extra boxes can carry an internal shipment suffix. Keep it local.
      const order = amazonOrderNumber(trackingNumber);
      if (order) {
        return `/api/protrack/amazon-orders/${order}/open`;
      }
      
      return null;
    default:
      return null;
  }
}
