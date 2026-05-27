// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ChimeraRegistry
/// @notice Registry and bounty escrow for Somnia-native adversarial agents.
/// @dev The contract is intentionally dependency-light for hackathon deploys. It exposes
///      explicit callback entrypoints that Somnia Agent Core contracts can call after
///      deterministic inference and multicall execution steps.
contract ChimeraRegistry {
    struct TargetProtocol {
        address protocol;
        address owner;
        address callback;
        uint256 bounty;
        uint256 totalPaid;
        uint256 maxSpendPerBlock;
        uint256 spendThisBlock;
        uint64 registeredAtBlock;
        uint64 lastSpendBlock;
        bool active;
        string metadataURI;
    }

    address public owner;
    address public agentManager;
    address public agentExecutor;

    mapping(address => TargetProtocol) private targets;
    mapping(address => bool) public trustedAgents;
    mapping(address => uint256) private activeIndexPlusOne;

    address[] private registeredTargets;
    address[] private activeTargets;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event AgentCoreUpdated(address indexed manager, address indexed executor);
    event TrustedAgentUpdated(address indexed agent, bool trusted);
    event TargetRegistered(
        address indexed protocol,
        address indexed protocolOwner,
        uint256 bounty,
        uint256 maxSpendPerBlock,
        string metadataURI
    );
    event TargetStatusUpdated(address indexed protocol, bool active);
    event BountyDeposited(address indexed protocol, address indexed funder, uint256 amount);
    event BountyPaid(address indexed protocol, address indexed recipient, uint256 amount, bytes32 exploitHash);
    event AgentMessage(bytes32 indexed messageId, address indexed protocol, address indexed caller, bytes payload);
    event InferenceResult(bytes32 indexed inferenceId, address indexed protocol, bytes rawJson);
    event MulticallExecution(
        bytes32 indexed executionId,
        address indexed protocol,
        bytes32 planHash,
        uint256 gasUsed,
        bool success,
        bytes result
    );

    error NotOwner();
    error NotAgentCore();
    error InvalidAddress();
    error InvalidTarget();
    error TargetAlreadyRegistered();
    error TargetNotRegistered();
    error TargetNotActive();
    error EmptyBounty();
    error SpendLimitExceeded();
    error TransferFailed();

    modifier onlyOwner() {
        _onlyOwner();
        _;
    }

    modifier onlyAgentCore() {
        _onlyAgentCore();
        _;
    }

    constructor(address initialAgentManager, address initialAgentExecutor) {
        owner = msg.sender;
        agentManager = initialAgentManager;
        agentExecutor = initialAgentExecutor;

        emit OwnershipTransferred(address(0), msg.sender);
        emit AgentCoreUpdated(initialAgentManager, initialAgentExecutor);
    }

    receive() external payable {
        revert EmptyBounty();
    }

    /// @notice Transfers registry administration to a new owner.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Updates Somnia Agent Core addresses after a testnet redeploy.
    function setAgentCore(address newAgentManager, address newAgentExecutor) external onlyOwner {
        if (newAgentManager == address(0) || newAgentExecutor == address(0)) revert InvalidAddress();
        agentManager = newAgentManager;
        agentExecutor = newAgentExecutor;
        emit AgentCoreUpdated(newAgentManager, newAgentExecutor);
    }

    /// @notice Allows a known agent vault or keeper to submit callbacks and bounty claims.
    function setTrustedAgent(address agent, bool trusted) external onlyOwner {
        if (agent == address(0)) revert InvalidAddress();
        trustedAgents[agent] = trusted;
        emit TrustedAgentUpdated(agent, trusted);
    }

    /// @notice Registers a protocol target and escrows a native STT bounty for exploit discovery.
    /// @param protocol Testnet protocol contract under stress testing.
    /// @param metadataURI Off-chain audit metadata, manifest, or IPFS URI.
    /// @param maxSpendPerBlock Per-block bounty payment ceiling enforced by this registry.
    /// @param callback Optional protocol callback that off-chain indexers can discover.
    function registerTarget(address protocol, string calldata metadataURI, uint256 maxSpendPerBlock, address callback)
        external
        payable
        returns (uint256 index)
    {
        if (protocol == address(0) || protocol.code.length == 0) revert InvalidTarget();
        if (targets[protocol].owner != address(0)) revert TargetAlreadyRegistered();
        if (msg.value == 0) revert EmptyBounty();
        if (maxSpendPerBlock == 0 || maxSpendPerBlock > msg.value) {
            maxSpendPerBlock = msg.value;
        }

        targets[protocol] = TargetProtocol({
            protocol: protocol,
            owner: msg.sender,
            callback: callback,
            bounty: msg.value,
            totalPaid: 0,
            maxSpendPerBlock: maxSpendPerBlock,
            spendThisBlock: 0,
            registeredAtBlock: uint64(block.number),
            lastSpendBlock: uint64(block.number),
            active: true,
            metadataURI: metadataURI
        });

        registeredTargets.push(protocol);
        _activate(protocol);

        emit TargetRegistered(protocol, msg.sender, msg.value, maxSpendPerBlock, metadataURI);
        return registeredTargets.length - 1;
    }

    /// @notice Adds bounty funds to an existing target.
    function depositBounty(address protocol) external payable {
        TargetProtocol storage target = _target(protocol);
        if (msg.value == 0) revert EmptyBounty();
        target.bounty += msg.value;
        emit BountyDeposited(protocol, msg.sender, msg.value);
    }

    /// @notice Enables or pauses a target. Protocol owners and registry owner can pause.
    function setTargetActive(address protocol, bool active) external {
        TargetProtocol storage target = _target(protocol);
        if (msg.sender != target.owner && msg.sender != owner) revert NotOwner();

        target.active = active;
        if (active) {
            _activate(protocol);
        } else {
            _deactivate(protocol);
        }

        emit TargetStatusUpdated(protocol, active);
    }

    /// @notice Updates the bounty spend ceiling for a target.
    function setMaxSpendPerBlock(address protocol, uint256 maxSpendPerBlock) external {
        TargetProtocol storage target = _target(protocol);
        if (msg.sender != target.owner && msg.sender != owner) revert NotOwner();
        if (maxSpendPerBlock == 0) revert SpendLimitExceeded();
        target.maxSpendPerBlock = maxSpendPerBlock;
    }

    /// @notice Pays a verified exploit bounty to the reporting agent.
    /// @dev Called by Somnia Agent Core or an explicitly trusted agent. The per-block ceiling
    ///      prevents a malfunctioning agent from draining all escrow in one block.
    function claimBounty(address protocol, address payable recipient, uint256 amount, bytes32 exploitHash)
        external
        onlyAgentCore
    {
        TargetProtocol storage target = _target(protocol);
        if (!target.active) revert TargetNotActive();
        if (recipient == address(0)) revert InvalidAddress();
        if (amount == 0 || amount > target.bounty) revert EmptyBounty();

        if (target.lastSpendBlock != uint64(block.number)) {
            target.lastSpendBlock = uint64(block.number);
            target.spendThisBlock = 0;
        }

        target.spendThisBlock += amount;
        if (target.spendThisBlock > target.maxSpendPerBlock) revert SpendLimitExceeded();

        target.bounty -= amount;
        target.totalPaid += amount;

        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit BountyPaid(protocol, recipient, amount, exploitHash);
    }

    /// @notice Generic Somnia Agent message callback for EVM-native agent integrations.
    function onAgentMessage(bytes32 messageId, address protocol, bytes calldata payload)
        external
        onlyAgentCore
        returns (bytes4)
    {
        _target(protocol);
        emit AgentMessage(messageId, protocol, msg.sender, payload);
        return this.onAgentMessage.selector;
    }

    /// @notice Records a deterministic inference result produced by Somnia validator consensus.
    function onInferenceResult(bytes32 inferenceId, address protocol, bytes calldata rawJson)
        external
        onlyAgentCore
        returns (bytes4)
    {
        _target(protocol);
        emit InferenceResult(inferenceId, protocol, rawJson);
        return this.onInferenceResult.selector;
    }

    /// @notice Records the execution result of an AgentExecutor multicall simulation.
    function onMulticallExecuted(
        bytes32 executionId,
        address protocol,
        bytes32 planHash,
        uint256 gasUsed,
        bool success,
        bytes calldata result
    ) external onlyAgentCore returns (bytes4) {
        _target(protocol);
        emit MulticallExecution(executionId, protocol, planHash, gasUsed, success, result);
        return this.onMulticallExecuted.selector;
    }

    function getTarget(address protocol) external view returns (TargetProtocol memory) {
        return _targetView(protocol);
    }

    function registeredTargetCount() external view returns (uint256) {
        return registeredTargets.length;
    }

    function activeTargetCount() external view returns (uint256) {
        return activeTargets.length;
    }

    function registeredTargetAt(uint256 index) external view returns (address) {
        return registeredTargets[index];
    }

    function getActiveTargets() external view returns (address[] memory) {
        return activeTargets;
    }

    function _target(address protocol) private view returns (TargetProtocol storage target) {
        target = targets[protocol];
        if (target.owner == address(0)) revert TargetNotRegistered();
    }

    function _targetView(address protocol) private view returns (TargetProtocol memory target) {
        target = targets[protocol];
        if (target.owner == address(0)) revert TargetNotRegistered();
    }

    function _activate(address protocol) private {
        if (activeIndexPlusOne[protocol] != 0) return;
        activeTargets.push(protocol);
        activeIndexPlusOne[protocol] = activeTargets.length;
    }

    function _deactivate(address protocol) private {
        uint256 indexPlusOne = activeIndexPlusOne[protocol];
        if (indexPlusOne == 0) return;

        uint256 index = indexPlusOne - 1;
        uint256 lastIndex = activeTargets.length - 1;
        if (index != lastIndex) {
            address moved = activeTargets[lastIndex];
            activeTargets[index] = moved;
            activeIndexPlusOne[moved] = index + 1;
        }

        activeTargets.pop();
        delete activeIndexPlusOne[protocol];
    }

    function _onlyOwner() private view {
        if (msg.sender != owner) revert NotOwner();
    }

    function _onlyAgentCore() private view {
        if (msg.sender != agentManager && msg.sender != agentExecutor && !trustedAgents[msg.sender]) {
            revert NotAgentCore();
        }
    }
}
