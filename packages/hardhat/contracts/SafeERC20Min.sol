// SPDX-License-Identifier: MIT
pragma solidity 0.7.6;

/// @notice Inlined minimal `IERC20` interface (avoids OpenZeppelin imports).
interface IERC20 {
    /// @dev Emitted when `value` tokens are moved from `from` to `to`.
    event Transfer(address indexed from, address indexed to, uint256 value);

    /// @dev Emitted when the allowance of `spender` for `owner` is set by a call to `approve`.
    event Approval(address indexed owner, address indexed spender, uint256 value);

    /// @dev Returns the value of tokens in existence.
    function totalSupply() external view returns (uint256);

    /// @dev Returns the value of tokens owned by `account`.
    function balanceOf(address account) external view returns (uint256);

    /// @dev Moves a `value` amount of tokens from the caller to `to`.
    function transfer(address to, uint256 value) external returns (bool);

    /// @dev Returns the remaining allowance of `spender` on behalf of `owner`.
    function allowance(address owner, address spender) external view returns (uint256);

    /// @dev Sets `value` as the allowance of `spender` over the caller's tokens.
    /// @dev The bool return is omitted to support USDT-style tokens.
    function approve(address spender, uint256 value) external;

    /// @dev Moves a `value` amount of tokens from `from` to `to` using the caller's allowance.
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

/// @notice Minimal safe ERC20 transfer library, minified from OpenZeppelin `SafeERC20` (v5.7.0).
/// @author Astraea (https://github.com/0xAstraea)
/// @author Modified from OpenZeppelin
/// (https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/token/ERC20/utils/SafeERC20.sol)
///
/// @dev Note:
/// - Tokens that return no value are supported.
/// - Reverting calls bubble the token's own revert reason.
/// - `revert` strings instead of custom errors.
library SafeERC20 {
    /*´:°•.°+.*•´.*:˚.°*.˚•´.°:°•.°•.*•´.*:˚.°*.˚•´.°:°•.°+.*•´.*:*/
    /*                      SAFE OPERATIONS                       */
    /*.•°:°.´+˚.*°.˚:*.´•*.+°.•°:´*.´•*.•°.•°:°.´:•˚°.*°.˚:*.´+°.•*/

    /// @dev Transfers `value` tokens to `to`.
    ///
    /// Requirements:
    /// - `token` must return `true` (or nothing, if it has code) and not revert.
    function safeTransfer(IERC20 token, address to, uint256 value) internal {
        if (!_safeTransfer(token, to, value)) {
            revert("SafeERC20: ERC20 operation did not succeed");
        }
    }

    /// @dev Transfers `value` tokens from `from` to `to`, spending the allowance given by `from` to calling contract.
    ///
    /// Requirements:
    /// - `token` must return `true` (or nothing, if it has code) and not revert.
    function safeTransferFrom(IERC20 token, address from, address to, uint256 value) internal {
        if (!_safeTransferFrom(token, from, to, value)) {
            revert("SafeERC20: ERC20 operation did not succeed");
        }
    }

    /*´:°•.°+.*•´.*:˚.°*.˚•´.°:°•.°•.*•´.*:˚.°*.˚•´.°:°•.°+.*•´.*:*/
    /*                      LOW-LEVEL CALLS                       */
    /*.•°:°.´+˚.*°.˚:*.´•*.+°.•°:´*.´•*.•°.•°:°.´:•˚°.*°.˚:*.´+°.•*/

    /// @dev Imitates a `token.transfer(to, value)` call, the return value is optional
    /// Reverting calls bubble the token's revert reason.
    function _safeTransfer(IERC20 token, address to, uint256 value) private returns (bool success) {
        bytes4 selector = token.transfer.selector;

        assembly {
            let fmp := mload(0x40)
            mstore(0x00, selector)
            mstore(0x04, and(to, shr(96, not(0))))
            mstore(0x24, value)
            success := call(gas(), token, 0, 0x00, 0x44, 0x00, 0x20)
            // if call success and return is true, all is good, otherwise we need to perform further checks
            if iszero(and(success, and(gt(returndatasize(), 0x1f), eq(mload(0x00), 1)))) {
                // if the call failed, bubble the token's revert reason
                if iszero(success) {
                    returndatacopy(fmp, 0x00, returndatasize())
                    revert(fmp, returndatasize())
                }
                // if the return value is not true, then the call is only successful if:
                // - the token address has code
                // - the returndata is empty
                success := and(iszero(returndatasize()), gt(extcodesize(token), 0))
            }
            mstore(0x40, fmp)
        }
    }

    /// @dev Imitates a `token.transferFrom(from, to, value)` call, the return value is optional
    /// Reverting calls bubble the token's revert reason.
    function _safeTransferFrom(IERC20 token, address from, address to, uint256 value)
    private
    returns (bool success)
    {
        bytes4 selector = token.transferFrom.selector;

        assembly {
            let fmp := mload(0x40)
            mstore(0x00, selector)
            mstore(0x04, and(from, shr(96, not(0))))
            mstore(0x24, and(to, shr(96, not(0))))
            mstore(0x44, value)
            success := call(gas(), token, 0, 0x00, 0x64, 0x00, 0x20)
            // if call success and return is true, all is good.
            // otherwise (not success or return is not true), we need to perform further checks
            if iszero(and(success, and(gt(returndatasize(), 0x1f), eq(mload(0x00), 1)))) {
                // if the call failed, bubble the token's revert reason
                if iszero(success) {
                    returndatacopy(fmp, 0x00, returndatasize())
                    revert(fmp, returndatasize())
                }
                // if the return value is not true, then the call is only successful if:
                // - the token address has code
                // - the returndata is empty
                success := and(iszero(returndatasize()), gt(extcodesize(token), 0))
            }
            mstore(0x40, fmp)
            mstore(0x60, 0)
        }
    }
}
