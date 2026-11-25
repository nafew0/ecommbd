export const loggerCtx = 'BdReturnsPlugin';

export const RETURN_SEQUENCE = 'bd_return_number_seq';

/** Created by the migration. Test databases, built from entities, run the same statement. */
export const CREATE_RETURN_SEQUENCE_SQL = `CREATE SEQUENCE IF NOT EXISTS "${RETURN_SEQUENCE}" START WITH 1001`;
