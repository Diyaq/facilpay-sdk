import { Keypair, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';

/**
 * A wallet-compatible signer. Implementations wrap a browser wallet (e.g.
 * Freighter) without adding a wallet library dependency to the SDK.
 */
export interface ContractSigner {
  /** Signs a transaction XDR and returns the signed XDR. */
  signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string>;
}

export interface SignAndSubmitOptions {
  /** Override the network passphrase passed to the signer. */
  networkPassphrase?: string;
}

/** Error thrown when a wallet signer rejects or fails to sign. */
export class ContractSigningError extends Error {
  override readonly name = 'ContractSigningError';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options as ErrorOptions);
  }
}

/**
 * Wraps a Stellar `Keypair` as a `ContractSigner` for servers and tests.
 */
export function keypairSigner(keypair: Keypair): ContractSigner {
  return {
    async signTransaction(xdr: string, opts: { networkPassphrase: string }): Promise<string> {
      const tx = TransactionBuilder.fromXDR(xdr, opts.networkPassphrase) as Transaction;
      tx.sign(keypair);
      return tx.toXDR();
    },
  };
}
