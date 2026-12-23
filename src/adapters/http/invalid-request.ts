import type { StandardSchemaValidationPipeOptions } from '@nestjs/common';

type SchemaIssues = Parameters<NonNullable<StandardSchemaValidationPipeOptions['exceptionFactory']>>[0];

export class InvalidRequest extends Error {
  readonly issues: { path: string; message: string }[];

  constructor(issues: SchemaIssues) {
    super('The request is not valid');
    this.issues = issues.map(({ path = [], message }) => ({
      path: path.map((part) => (typeof part === 'object' ? part.key : part)).join('.'),
      message,
    }));
  }
}
