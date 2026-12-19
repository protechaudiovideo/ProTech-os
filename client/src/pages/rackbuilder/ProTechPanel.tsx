import { useId } from 'react';
import { Cctv, Globe, HouseWifi, Lightbulb, LockKeyhole, Mail, Monitor, Phone, Plug, Volume2, Wifi } from 'lucide-react';

// Installed ProTech faceplate, drawn from the shop's rack photo. Site ID stays blank.
export function ProTechPanel() {
  const id = useId();
  const icons = [HouseWifi, Plug, Lightbulb, Cctv, Wifi, Volume2, LockKeyhole, Monitor];
  return <g>
    <defs>
      <linearGradient id={id + 'facets'}>
        <stop stopColor="#4da5d4" /><stop offset=".49" stopColor="#5d667a" /><stop offset="1" stopColor="#619bcd" />
      </linearGradient>
      <clipPath id={id + 'tech'}><rect x="505" y="2" width="90" height="60" /></clipPath>
    </defs>
    <rect x="2" y="2" width="996" height="86" fill={'url(#' + id + 'facets)'} />
    <path d="M2 60L113 3H68L41 62H2M140 62L282 3H187ZM247 62L318 3H417L364 62ZM673 62L597 2H651ZM714 62L754 3H798ZM892 62L936 3H998V62Z" fill="#d1f1ff" opacity=".26" />
    <path d="M97 62L123 3H229L190 62ZM244 3L371 62H417L378 3ZM532 62L607 3L633 62ZM653 3L713 62L878 3ZM800 3L766 62H869Z" fill="#213d78" opacity=".4" />
    <path d="M66 4L268 62H154ZM622 3L818 62H690Z" fill="#6bc4f2" opacity=".65" />
    <path d="M396 3H641L592 62H380Z" fill="#5d6576" opacity=".94" />
    <rect x="2" y="62" width="996" height="26" fill="#f2f4f5" />
    <g color="#fff">
      {icons.map((Icon, i) => <g key={i} transform={'translate(' + ((i < 4 ? 60 : 940) + (i < 4 ? i : i-7)*78) + ',30)'}>
        {Icon === Plug && <circle r="20" fill="none" stroke="white" strokeWidth="4" />}
        <Icon x="-21" y="-21" width="42" height="42" strokeWidth="3" transform={Icon === Plug ? 'scale(.68)' : undefined} />
      </g>)}
    </g>
    <image href="/brand/protech-logo-trim-dark.png" x="426" y="4" width="148" height="53" style={{ filter: 'brightness(1.38) saturate(.75)' }} />
    <image href="/brand/protech-logo-trim-dark.png" x="426" y="4" width="148" height="53" style={{ filter: 'brightness(0) invert(1)' }} clipPath={'url(#' + id + 'tech)'} />
    <g fill="#414b58" color="#414b58" fontSize="9">
      <Globe x="46" y="70" width="10" height="10" /><text x="60" y="78">protechaudiovideo.com</text>
      <Mail x="164" y="70" width="10" height="10" /><text x="178" y="78">contact@protechaudiovideo.com</text>
      <Phone x="324" y="70" width="10" height="10" /><text x="338" y="78">(267) 398-3756</text>
      <text x="754" y="78">Site ID</text>
    </g>
  </g>;
}
