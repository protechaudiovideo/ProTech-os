// Layout's ProTech device icon registry, ported unchanged from the standalone app (LAY-10).
// Each icon is drawn from simple primitives so the same definition renders
// on screen (SVG) and in exported PDFs (pdf-lib). Sizes are in "icon units":
// 1 unit = the project's base icon size (a fraction of the page width).

export type Shape = 'circle' | 'box' | 'wide' | 'hex' | 'camera' | 'bar' | 'half' | 'diamond' | 'tri'

export interface DeviceDef {
  type: string
  name: string // legend text
  code: string // letters inside the icon
  shape: Shape
  color: string // stroke + text color (hex)
  fill?: string // optional fill (defaults to white)
  category: 'Audio' | 'Video' | 'Network' | 'Control' | 'Security' | 'Lighting & Shades' | 'Other'
}

export const DEVICES: DeviceDef[] = [
  // Audio
  { type: 'ceiling_speaker', name: 'In-Ceiling Speaker', code: 'S', shape: 'circle', color: '#3346b8', category: 'Audio' },
  { type: 'wall_speaker', name: 'In-Wall Speaker', code: 'S', shape: 'box', color: '#e0b400', category: 'Audio' },
  { type: 'wall_sub', name: 'In-Wall Subwoofer', code: 'SW', shape: 'box', color: '#e02424', category: 'Audio' },
  { type: 'outdoor_speaker', name: 'Outdoor Speaker', code: 'OS', shape: 'box', color: '#c0398a', category: 'Audio' },
  { type: 'landscape_speaker', name: 'Landscape Speaker', code: 'LS', shape: 'half', color: '#c0398a', category: 'Audio' },
  // Video
  { type: 'tv', name: 'TV', code: 'TV', shape: 'wide', color: '#f06a1d', category: 'Video' },
  { type: 'soundbar', name: 'Soundbar', code: 'SB', shape: 'wide', color: '#1f8a3a', category: 'Video' },
  { type: 'projector', name: 'Projector', code: 'PJ', shape: 'box', color: '#f06a1d', category: 'Video' },
  { type: 'screen', name: 'Projection Screen', code: '', shape: 'bar', color: '#f06a1d', category: 'Video' },
  // Network
  { type: 'ap', name: 'Wireless Access Point', code: 'AP', shape: 'circle', color: '#5cb85c', category: 'Network' },
  { type: 'outdoor_ap', name: 'Outdoor Access Point', code: 'OAP', shape: 'circle', color: '#2e8b57', category: 'Network' },
  { type: 'data_jack', name: 'Data Jack', code: 'D', shape: 'tri', color: '#1f6fd1', category: 'Network' },
  { type: 'rack', name: 'Rack', code: 'R', shape: 'box', color: '#6b7280', category: 'Network' },
  // Control
  { type: 'touchscreen', name: 'Touchscreen', code: 'TS', shape: 'box', color: '#38b6e0', category: 'Control' },
  { type: 'tabletop_ts', name: 'Tabletop Touchscreen', code: 'TT', shape: 'box', color: '#38b6e0', category: 'Control' },
  { type: 'keypad', name: 'Keypad', code: 'KP', shape: 'box', color: '#0e7490', category: 'Control' },
  { type: 'voice_mic', name: 'Voice Microphone', code: 'M', shape: 'circle', color: '#c0398a', category: 'Control' },
  // Security
  { type: 'camera', name: 'IP Security Camera', code: '', shape: 'camera', color: '#3346b8', category: 'Security' },
  { type: 'doorbell', name: 'Video Doorbell', code: 'DB', shape: 'hex', color: '#7b3fbf', category: 'Security' },
  { type: 'smart_lock', name: 'Smart Lock', code: 'L', shape: 'hex', color: '#4b5563', category: 'Security' },
  { type: 'alarm_panel', name: 'Alarm Panel', code: 'AL', shape: 'box', color: '#b91c1c', category: 'Security' },
  { type: 'smoke_co', name: 'Smoke / CO Detector', code: 'SD', shape: 'circle', color: '#b91c1c', category: 'Security' },
  { type: 'glass_break', name: 'Glass Break Sensor', code: 'GB', shape: 'diamond', color: '#b91c1c', category: 'Security' },
  { type: 'flood', name: 'Flood Detector', code: 'FD', shape: 'diamond', color: '#0369a1', category: 'Security' },
  { type: 'door_sensor', name: 'Door / Window Sensor', code: 'DS', shape: 'diamond', color: '#6d28d9', category: 'Security' },
  { type: 'motion', name: 'Motion Sensor', code: 'MS', shape: 'diamond', color: '#6d28d9', category: 'Security' },
  // Lighting & shades
  { type: 'shade', name: 'Motorized Shade', code: '', shape: 'bar', color: '#d946ef', category: 'Lighting & Shades' },
  { type: 'lighting_keypad', name: 'Lighting Keypad', code: 'LK', shape: 'box', color: '#a16207', category: 'Lighting & Shades' },
  { type: 'dimmer', name: 'Smart Dimmer', code: 'DM', shape: 'box', color: '#a16207', category: 'Lighting & Shades' },
  { type: 'lighting_processor', name: 'Lighting Processor', code: 'LP', shape: 'box', color: '#a16207', category: 'Lighting & Shades' },
]

export const DEVICE_MAP: Record<string, DeviceDef> = Object.fromEntries(DEVICES.map((d) => [d.type, d]))

export const CATEGORIES = ['Audio', 'Video', 'Network', 'Control', 'Security', 'Lighting & Shades', 'Other'] as const

/** Icon footprint in icon units (width, height) before the per-device size multiplier. */
export function shapeSize(shape: Shape, code: string): [number, number] {
  switch (shape) {
    case 'circle':
      return [1, 1]
    case 'box':
      return [code.length > 1 ? 1.35 : 1, 1]
    case 'wide':
      return [2.4, 0.95]
    case 'bar':
      return [3, 0.35]
    case 'hex':
      return [1.15, 1]
    case 'camera':
      return [1.3, 1]
    case 'half':
      return [1.2, 0.75]
    case 'diamond':
      return [1.15, 1.15]
    case 'tri':
      return [1.1, 1]
  }
}

/** Base icon size in PDF points for a page of the given width. Matches ProTech's
 * hand-made plans (icon diameter ~1/55 of the sheet width), capped at ~0.4" printed
 * so large-format sheets don't get oversized icons. */
export function baseIconPt(pageWidthPt: number, iconScale: number) {
  return Math.min(pageWidthPt / 55, 30) * iconScale
}
