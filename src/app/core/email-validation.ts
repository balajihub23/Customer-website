import { FormControl, Validators } from '@angular/forms';

export function validEmail(value: string): boolean {
  const email = value.trim();
  return /\.[a-z]{2,63}$/i.test(email) && !Validators.email(new FormControl(email));
}
