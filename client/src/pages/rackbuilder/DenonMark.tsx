// The X-series uses the gold finish on the front. The S-series and rear labels use silver.
export function DenonMark({ x, y, width, fill = '#dce0e5' }: { x: number; y: number; width: number; fill?: string }) {
  return <svg x={x} y={y} width={width} height={width * .22} viewBox="0 0 212 47" fill={fill} data-mark="denon">
    <path fillRule="evenodd" d="M0 1H10C26 1 35 10 35 23S26 45 10 45H0ZM7 7.5V38.5H10C22 38.5 28 33 28 23S22 7.5 10 7.5Z" />
    <path d="M43 1H68V8H50V18H64V25H50V38H68V45H43ZM76 45V0L106 28V1H113V46L83 16V45ZM175 45V0L205 28V1H212V46L182 16V45Z" />
    <circle cx="144" cy="23.5" r="20" fill="none" stroke={fill} strokeWidth="7" />
  </svg>;
}
