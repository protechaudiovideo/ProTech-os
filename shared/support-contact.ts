// The contact is the same at every site. Never embed the invitation or payer data.
export const support = {
  name: 'ProTech 24/7 Support',
  company: 'ProTech Audio & Video',
  phone: '(267) 214-6664',
  number: '+12672146664',
  email: 'support@protechaudiovideo.com',
};
export const supportCard = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'N:' + support.name + ';;;;',
  'FN:' + support.name,
  'ORG:' + support.company,
  'TEL;TYPE=WORK,VOICE,CELL:' + support.number,
  'EMAIL;TYPE=INTERNET,WORK:' + support.email,
  'NOTE:Call or text any time for help with your ProTech system.',
  'END:VCARD',
  '',
].join('\r\n');
