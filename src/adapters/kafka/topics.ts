export type KafkaConnection = { brokers: string[]; tls: boolean };

/** Where each type of event goes. */
export const TOPICS = { TransferPosted: 'ledger.transfers', BlockSealed: 'ledger.blocks' };
