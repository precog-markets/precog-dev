// SPDX-License-Identifier: MIT
pragma solidity >=0.6.0 <0.8.0;

/**
 * @title IERC1271Wallet: Minimal interface for EIP-1271 smart contract signature validation
 * @notice Enables smart contract accounts to validate signatures (e.g. smart wallets, EIP-7702 delegated EOAs)
 * @dev See https://eips.ethereum.org/EIPS/eip-1271
 */
interface IERC1271Wallet {
    /** @notice Validates a signature for the received digest (must return the ERC-1271 magic value on success) */
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4 magicValue);
}
