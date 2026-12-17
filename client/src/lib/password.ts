export const passwordHint = 'Use 12–200 characters with at least one punctuation mark or symbol. Change your password every 365 days.';

export const newPasswordProps = {
  autoComplete: 'new-password',
  minLength: 12,
  maxLength: 200,
  pattern: String.raw`.*[\p{P}\p{S}].*`,
  title: passwordHint,
  'aria-describedby': 'password-hint',
};
