// src/validators/email.rules.js — an address someone signs up with has to be one that can receive mail.
import { body } from 'express-validator';
import { cleanEmail, domainTakesMail, suggestEmail } from '../utils/emailAddress.js';

/** Cleans what was typed, then refuses a bad shape, a misspelled provider and a domain that takes no mail. */
export const realEmail = (field = 'email') => [
  body(field)
    .customSanitizer(cleanEmail)
    .isEmail().withMessage('Valid email is required').bail()
    .custom((value) => {
      const better = suggestEmail(value);
      if (better) throw new Error(`Did you mean ${better}?`);
      return true;
    }).bail()
    .custom(async (value) => {
      if (!(await domainTakesMail(value))) throw new Error('This email address does not exist');
    }),
];
