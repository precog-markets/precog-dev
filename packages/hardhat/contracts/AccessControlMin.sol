// SPDX-License-Identifier: MIT
pragma solidity 0.7.6;

/// @notice Minimal role-based access control, minified from OpenZeppelin `AccessControl` (v5.7.0).
/// @author Astraea (https://github.com/0xAstraea)
/// @author Modified from OpenZeppelin
/// (https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/access/AccessControl.sol)
///
/// @dev Note:
/// - Minified:`require` strings instead of custom errors. No role member enumeration, no ERC-165.
///
/// If you are overriding:
/// - Grant initial roles with `_grantRole` in the constructor (there is no `_setupRole`).
/// - Check that the overridden function is actually used in the flow you want to change.
abstract contract AccessControl {
    /*´:°•.°+.*•´.*:˚.°*.˚•´.°:°•.°•.*•´.*:˚.°*.˚•´.°:°•.°+.*•´.*:*/
    /*                           EVENTS                           */
    /*.•°:°.´+˚.*°.˚:*.´•*.+°.•°:´*.´•*.•°.•°:°.´:•˚°.*°.˚:*.´+°.•*/

    /// @dev Emitted when `newAdminRole` is set as `role`'s admin role, replacing `previousAdminRole`.
    event RoleAdminChanged(bytes32 indexed role, bytes32 indexed previousAdminRole, bytes32 indexed newAdminRole);

    /// @dev Emitted when `account` is granted `role`. `sender` is the account that originated the call.
    event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender);

    /// @dev Emitted when `account` is revoked `role`. `sender` is the account that originated the call.
    event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender);

    /*´:°•.°+.*•´.*:˚.°*.˚•´.°:°•.°•.*•´.*:˚.°*.˚•´.°:°•.°+.*•´.*:*/
    /*                          STORAGE                           */
    /*.•°:°.´+˚.*°.˚:*.´•*.+°.•°:´*.´•*.•°.•°:°.´:•˚°.*°.˚:*.´+°.•*/

    /// @dev The role data of `role` is given by `_roles[role]`:
    /// - `_roles[role].hasRole[account]` is true if `account` has been granted `role`.
    /// - `_roles[role].adminRole` is the admin role that controls `role`.
    struct RoleData {
        mapping(address => bool) hasRole;
        bytes32 adminRole;
    }

    /// @dev The mapping of all roles.
    mapping(bytes32 => RoleData) private _roles;

    /// @dev The default admin role. Also the admin of itself.
    bytes32 public constant DEFAULT_ADMIN_ROLE = 0x00;

    /*´:°•.°+.*•´.*:˚.°*.˚•´.°:°•.°•.*•´.*:˚.°*.˚•´.°:°•.°+.*•´.*:*/
    /*                       ACCESS CONTROL                       */
    /*.•°:°.´+˚.*°.˚:*.´•*.+°.•°:´*.´•*.•°.•°:°.´:•˚°.*°.˚:*.´+°.•*/

    /// @dev Returns whether `account` has been granted `role`.
    function hasRole(bytes32 role, address account) public view virtual returns (bool) {
        return _roles[role].hasRole[account];
    }

    /// @dev Returns the admin role that controls `role`. A zero value means `DEFAULT_ADMIN_ROLE`.
    function getRoleAdmin(bytes32 role) public view virtual returns (bytes32) {
        return _roles[role].adminRole;
    }

    /// @dev Grants `role` to `account`.
    ///
    /// Requirements:
    /// - The caller must have `role`'s admin role.
    ///
    /// Emits a {RoleGranted} event.
    function grantRole(bytes32 role, address account) public virtual onlyRole(getRoleAdmin(role)) {
        _grantRole(role, account);
    }

    /// @dev Revokes `role` from `account`.
    ///
    /// Requirements:
    /// - The caller must have `role`'s admin role.
    ///
    /// Emits a {RoleRevoked} event.
    function revokeRole(bytes32 role, address account) public virtual onlyRole(getRoleAdmin(role)) {
        _revokeRole(role, account);
    }

    /// @dev Revokes `role` from the calling account.
    /// Provides a mechanism for accounts to lose their privileges if they are compromised
    ///
    /// Requirements:
    /// - The caller must be `callerConfirmation`.
    ///
    /// Emits a {RoleRevoked} event.
    function renounceRole(bytes32 role, address callerConfirmation) public virtual {
        require(callerConfirmation == _msgSender(), "AccessControl: can only renounce roles for self");
        _revokeRole(role, callerConfirmation);
    }

    /*´:°•.°+.*•´.*:˚.°*.˚•´.°:°•.°•.*•´.*:˚.°*.˚•´.°:°•.°+.*•´.*:*/
    /*                INTERNAL ROLE FUNCTIONS                    */
    /*.•°:°.´+˚.*°.˚:*.´•*.+°.•°:´*.´•*.•°.•°:°.´:•˚°.*°.˚:*.´+°.•*/

    /// @dev Minimal `Context` override point for ERC-2771 meta-transaction support.
    function _msgSender() internal view virtual returns (address) {
        return msg.sender;
    }

    /// @dev Modifier that checks that the calling account has a specific role.
    /// Reverts with a standardized string if it is missing.
    modifier onlyRole(bytes32 role) {
        _checkRole(role);
        _;
    }

    /// @dev Reverts if `_msgSender()` is missing `role`.
    function _checkRole(bytes32 role) internal view virtual {
        _checkRole(role, _msgSender());
    }

    /// @dev Reverts if `account` is missing `role`.
    function _checkRole(bytes32 role, address account) internal view virtual {
        require(hasRole(role, account), "AccessControl: account is missing role");
    }

    /// @dev Sets `adminRole` as `role`'s admin role.
    ///
    /// Emits a {RoleAdminChanged} event.
    function _setRoleAdmin(bytes32 role, bytes32 adminRole) internal virtual {
        bytes32 previousAdminRole = getRoleAdmin(role);
        _roles[role].adminRole = adminRole;
        emit RoleAdminChanged(role, previousAdminRole, adminRole);
    }

    /// @dev Attempts to grant `role` to `account`, returning whether the role was granted.
    /// Unlike `grantRole`, this function does not perform any access checks.
    ///
    /// Emits a {RoleGranted} event if granted.
    function _grantRole(bytes32 role, address account) internal virtual returns (bool) {
        if (!hasRole(role, account)) {
            _roles[role].hasRole[account] = true;
            emit RoleGranted(role, account, _msgSender());
            return true;
        } else {
            return false;
        }
    }

    /// @dev Attempts to revoke `role` from `account`, returning whether the role was revoked.
    /// Unlike `revokeRole`, this function does not perform any access checks.
    ///
    /// Emits a {RoleRevoked} event if revoked.
    function _revokeRole(bytes32 role, address account) internal virtual returns (bool) {
        if (hasRole(role, account)) {
            _roles[role].hasRole[account] = false;
            emit RoleRevoked(role, account, _msgSender());
            return true;
        } else {
            return false;
        }
    }
}
