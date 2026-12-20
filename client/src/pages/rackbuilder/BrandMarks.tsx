// Faceplate printing, drawn as paths so the marks keep their shape in print and on mobile.
type MarkProps = { x: number; y: number; width: number };

// AN-220-RT and AN-series switches use the same two arcs and single-storey "a".
export function AraknisMark({ x, y, width }: MarkProps) {
  return <svg data-mark="araknis" x={x} y={y} width={width} height={width * 55 / 180} viewBox="0 0 180 55"
    aria-hidden="true" fill="none" stroke="#f4f5f7" strokeWidth="3.5">
    <path d="M1.5 13Q10 -3 27 3.5M7 15Q14 5 25 9" />
    <circle cx="22" cy="26.5" r="12.5" />
    <path d="M34.5 13V40M46 13V40M46 24Q50 11 59 15" />
    <circle cx="74.5" cy="26.5" r="12.5" />
    <path d="M87 13V40M98.5 3V40M117 13L100 26L117 40M125 13V40M125 25C125 12 145 7 145 23V40M156 13V40" />
    <circle cx="156" cy="5" r="2.8" fill="#f4f5f7" stroke="none" />
    <path d="M178 17C169 8 160 19 171 25C188 33 171 45 164 35" />
    <g strokeWidth="1.35">
      <path d="M75 55V48L80.5 54.5V47M94 48H89V54H94M89 51H93M101 48H107M104 48V55M114.5 47.5L117 54L119.5 48L122 54L124 47.5" />
      <circle cx="135.5" cy="51" r="3.2" />
      <path d="M147 55V48H150Q154 49.7 150 51.5H147M150 51.5L152.5 54.5M161 47.5V55M166 47.5L161 52M163 50.5L166 54.5M178 48.5C173 46 172 50 175.5 51S178 56 173.5 53.5" />
    </g>
  </svg>;
}

// QSC mark on the Core Nano and Core 110f, with the short, squared-off Q tail.
export function QscMark({ x, y, width }: MarkProps) {
  return <svg data-mark="qsc" x={x} y={y} width={width} height={width * 20.7 / 101.8} viewBox="0 0 101.8 20.7"
    aria-hidden="true" fill="#f4f5f7" stroke="none">
    <path fillRule="evenodd" d="M5.3 0H29Q33.5 0 33.5 3.5V15Q33.5 18.5 29 18.5H26.1V20.7H19.7V18.5H5.3C1.4 18.5 0 15.8 0 9.25S1.4 0 5.3 0Z
      M8.8 3.6H27.8Q28.7 3.6 28.7 4.5V13.8Q28.7 14.7 27.8 14.7H26.1V12.5H19.7V14.7H8.8Q7.9 14.7 7.9 13.8V4.5Q7.9 3.6 8.8 3.6Z" />
    <path d="M40.2 0H66.9Q67.6 0 67.6 .7V3Q67.6 3.8 66.9 3.8H45.1Q44.5 3.8 44.5 4.4V6.8Q44.5 7.4 45.1 7.4H63.6Q67.9 7.4 67.9 13T63.6 18.5H36.9Q36.1 18.5 36.1 17.8V15.6Q36.1 14.9 36.9 14.9H58.7Q59.2 14.9 59.2 14.3V11.7Q59.2 11.1 58.7 11.1H40.2Q35.8 11.1 35.8 5.6T40.2 0Z" />
    <path d="M75.4 0H101.2Q101.8 0 101.8 .6V3.1Q101.8 3.7 101.2 3.7H78.7Q78.1 3.7 78.1 4.3V14.2Q78.1 14.8 78.7 14.8H101.2Q101.8 14.8 101.8 15.4V17.9Q101.8 18.5 101.2 18.5H75.4C71.4 18.5 70 15.8 70 9.25S71.4 0 75.4 0Z" />
  </svg>;
}
