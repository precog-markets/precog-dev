/**
 * BasicEOABatchExecutor (BEBE) libs for get deployed data and addresses
 *
 * Deployed contract: https://etherscan.io/address/0x00000000bebedb7c30ee418158e26e31a5a8f3e2#code
 * Based on official repo: https://github.com/vectorized/bebe (Solady BasicEOABatchExecutor)
 */


export const BEBE_ADDRESS = "0x00000000bebedb7c30ee418158e26e31a5a8f3e2";


export const BEBE_ABI = [
    {
        "inputs": [],
        "name": "FnSelectorNotRecognized",
        "type": "error"
    },
    {
        "inputs": [],
        "name": "UnsupportedExecutionMode",
        "type": "error"
    },
    {
        "stateMutability": "payable",
        "type": "fallback"
    },
    {
        "inputs": [
            {
                "internalType": "bytes32",
                "name": "mode",
                "type": "bytes32"
            },
            {
                "internalType": "bytes",
                "name": "executionData",
                "type": "bytes"
            }
        ],
        "name": "execute",
        "outputs": [],
        "stateMutability": "payable",
        "type": "function"
    },
    {
        "inputs": [
            {
                "internalType": "bytes32",
                "name": "hash",
                "type": "bytes32"
            },
            {
                "internalType": "bytes",
                "name": "signature",
                "type": "bytes"
            }
        ],
        "name": "isValidSignature",
        "outputs": [
            {
                "internalType": "bytes4",
                "name": "result",
                "type": "bytes4"
            }
        ],
        "stateMutability": "view",
        "type": "function"
    },
    {
        "inputs": [
            {
                "internalType": "bytes32",
                "name": "mode",
                "type": "bytes32"
            }
        ],
        "name": "supportsExecutionMode",
        "outputs": [
            {
                "internalType": "bool",
                "name": "result",
                "type": "bool"
            }
        ],
        "stateMutability": "view",
        "type": "function"
    },
    {
        "stateMutability": "payable",
        "type": "receive"
    }
];


export const BEBE_BYTECODE = "0x608060405260043610610037575f3560e01c80631626ba7e14610077578063d03c7914146100cc578063e9ae5c531461012e5761003e565b3661003e57005b5f3560e01c63bc197c81811463f23a6e6182141763150b7a028214171561006957806020526020603cf35b50633c10b94e5f526004601cfd5b348015610082575f5ffd5b5061009661009136600461034f565b610143565b6040517fffffffff0000000000000000000000000000000000000000000000000000000090911681526020015b60405180910390f35b3480156100d7575f5ffd5b5061011e6100e63660046103c6565b690100000000007821000160b09190911c69ffff00000000ffffffff1690811460011b69010000000000000000009190911417151590565b60405190151581526020016100c3565b61014161013c36600461034f565b610181565b005b5f8030610151868686610210565b73ffffffffffffffffffffffffffffffffffffffff1614905080155f03631626ba7e1760e01b9150509392505050565b690100000000007821000160b084901c69ffff00000000ffffffff1690811460011b69010000000000000000009190911417365f8181846101c957637f1812755f526004601cfd5b5085358087016020810194503592505f906040116002861411156101f7575050602080860135860190810190355b610206888888878787876102b1565b5050505050505050565b5f604051826040811461022b576041811461026b575061029c565b60208581013560ff81901c601b0190915285356040527f7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff1660605261027c565b60408501355f1a6020526040856040375b50845f526020600160805f60015afa5191505f606052806040523d6102a9575b638baa579f5f526004601cfd5b509392505050565b806102d1573330146102c1575f5ffd5b6102cc84845f6102de565b6102d5565b5f5ffd5b50505050505050565b600582901b5f5b81811461032557602081810191860135860180358015300217918181013591604081013501908101903561031c848484848b61032c565b505050506102e5565b5050505050565b604051828482375f388483888a5af1610347573d5f823e3d81fd5b505050505050565b5f5f5f60408486031215610361575f5ffd5b83359250602084013567ffffffffffffffff81111561037e575f5ffd5b8401601f8101861361038e575f5ffd5b803567ffffffffffffffff8111156103a4575f5ffd5b8660208284010111156103b5575f5ffd5b939660209190910195509293505050565b5f602082840312156103d6575f5ffd5b503591905056fea26469706673582212206ce1d5bc0c9cb9c561d9a64e1fe7ff4357595ef24fe8fd6c003fb95f0b76c55064736f6c634300081c0033";
