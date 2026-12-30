import { useState, useMemo, lazy, Suspense } from 'react'
import { useAccount, useConnect, useDisconnect, useChainId, useSwitchChain, useConnectors } from 'wagmi'
import { targetChain } from './lib/chainConfig'
import { useEntityPosition } from './hooks/useEntityPosition'
import { useActiveListings, useListCredits, usePurchaseListing, useCancelListing } from './hooks/useMarketplace'
import { useLiveFeed } from './hooks/useLiveFeed'
import { useCarbonAward } from './hooks/useCarbonAward'
import { useEntityProfile } from './hooks/useEntityProfile'
import { useMyRequests } from './hooks/useMyRequests'
import { calculateCredits } from './lib/carbonCalculator'
import { ListingStatus } from './lib/contracts'
import { BusinessOnboardingModal } from './components/BusinessOnboardingModal'
import { SpotlightCard } from './components/SpotlightCard'
import MarketplacePage from './pages/MarketplacePage'
import PurchaseSuccess from './pages/PurchaseSuccess'
import LoginPage from './pages/LoginPage'
import SignupPage from './pages/SignupPage'
import { useAuth } from './context/AuthContext'
import ThemeToggle from './components/ThemeToggle'
import './App.css'

const UserTransactions = lazy(() => import('./pages/UserTransactions'))
const BusinessAnalytics = lazy(() => import('./pages/BusinessAnalytics'))
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'))
const VerifyTransaction = lazy(() => import('./pages/VerifyTransaction'))

function RouteFallback() {
  return <div className="app-lazy-fallback">Loading view…</div>
}

// ── Helpers ────────────────────────────────────────────────────────────────

function NetBadge({ net }) {
  const isPositive = net >= 0n
  return (
    <span className={`net-badge ${isPositive ? 'positive' : 'negative'}`}>
      {isPositive ? '+' : ''}{net.toString()} credits
    </span>
  )
}

// ── Main App ────────────────────────────────────────────────────────────────

export default function App() {
  const { user, token, loading: authLoading, logout } = useAuth()
  const isAdmin = user?.role === 'ADMIN'

  // Auth view toggle (login ↔ signup)
  const [authView, setAuthView] = useState('login')

  const { address, isConnected } = useAccount()
  const { connect, error: connectError } = useConnect()
  const { disconnect } = useDisconnect()
  const chainId = useChainId()
  const { switchChain } = useSwitchChain()
  const connectors = useConnectors()
  const isWrongChain = isConnected && chainId !== targetChain.id

  const { credits, debt, netCredits, availableNetCredits, isLoading: posLoading, refetch: refetchPos } = useEntityPosition()
  const { listings, isLoading: listLoading, refetch: refetchListings } = useActiveListings()
  const { listCredits, isPending: isListing, error: listError } = useListCredits()
  const { purchase, isPending: isPurchasing, error: purchaseError } = usePurchaseListing()
  const { cancel, isPending: isCancelling } = useCancelListing()
  const { events, connected: wsConnected } = useLiveFeed()
  const { isSubmitting, result, error: awardError, submitActivity, reset: resetAward } = useCarbonAward(token)
  const { accountId, businessName, needsOnboarding, createProfile, loading: profileLoading, error: profileError } = useEntityProfile()
  const { requests: myRequests, loading: myRequestsLoading, error: myRequestsError, refetch: refetchMyRequests } = useMyRequests(token)

  const [listAmount, setListAmount] = useState('')
  const [listPriceEth, setListPriceEth] = useState('')
  const [localListError, setLocalListError] = useState(null)

  // ── View State ─────────────────────────────────────────────────────────────
  const [currentView, setCurrentView] = useState('marketplace')
  const [lastTxHash, setLastTxHash] = useState(null)

  const isVerifyRoute = typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/verify'
  const verifyTxParam = useMemo(() => {
    if (typeof window === 'undefined') return ''
    const params = new URLSearchParams(window.location.search)
    return (params.get('tx') || params.get('hash') || '').trim()
  }, [])

  // ── Carbon calculator inputs ───────────────────────────────────────────────
  const [calcInputs, setCalcInputs] = useState({
    energyKwh: '', carbonEmittedKg: '', vehicleKm: '',
    recycleKg: '', treesPlanted: '', cleanEnergyKwh: '',
  })
  const calcResult = useMemo(() => calculateCredits({
    energyKwh: parseFloat(calcInputs.energyKwh) || 0,
    carbonEmittedKg: parseFloat(calcInputs.carbonEmittedKg) || 0,
    vehicleKm: parseFloat(calcInputs.vehicleKm) || 0,
    recycleKg: parseFloat(calcInputs.recycleKg) || 0,
    treesPlanted: parseFloat(calcInputs.treesPlanted) || 0,
    cleanEnergyKwh: parseFloat(calcInputs.cleanEnergyKwh) || 0,
  }), [calcInputs])

  function setCalc(field, val) {
    resetAward()
    setLocalListError(null)
    setCalcInputs(prev => ({ ...prev, [field]: val }))
  }

  function handleConnect() {
    const connector = connectors[0]
    if (connector) connect({ connector, chainId: targetChain.id })
  }

  // Disconnect wallet AND clear JWT together
  function handleLogout() {
    if (isConnected) disconnect()
    logout()
  }

  async function handleList(e) {
    e.preventDefault()
    setLocalListError(null)
    const trimmed = String(listAmount ?? '').trim()
    if (!/^\d+$/.test(trimmed)) {
      setLocalListError('Enter a valid whole number of credits to list.')
      return
    }
    const amountBig = BigInt(trimmed)
    if (amountBig <= 0n) {
      setLocalListError('Amount must be greater than zero.')
      return
    }
    const available = availableNetCredits ?? netCredits
    if (available <= 0n) {
      setLocalListError('You have no available net credits to sell (offset debt or cancel open listings first).')
      return
    }
    if (available < amountBig) {
      setLocalListError(`Insufficient available net credits. You only have ${available.toString()} available to sell.`)
      return
    }
    try {
      await listCredits(amountBig, listPriceEth)
      setListAmount('')
      setListPriceEth('')
      await Promise.all([refetchListings(), refetchPos()])
    } catch (err) {
      setLocalListError(err?.shortMessage || err?.message || 'Listing transaction failed.')
    }
  }

  async function handleBuy(listingId, amount, pricePerCredit, isPartial = false) {
    try {
      const txHash = await purchase(
        listingId,
        amount * pricePerCredit,
        isPartial ? amount : null
      )
      await Promise.all([refetchListings(), refetchPos()])
      if (txHash) {
        setLastTxHash(txHash)
        setCurrentView('purchase-success')
      }
    } catch (e) {
      console.error('Purchase failed', e)
    }
  }

  async function handleCancel(listingId) {
    try {
      await cancel(listingId)
      await Promise.all([refetchListings(), refetchPos()])
    } catch (e) {
      console.error('Cancel failed', e)
    }
  }

  async function handleAwardSubmit(e) {
    e.preventDefault()
    const ok = await submitActivity(address, calcResult.emissions, calcResult.reductions)
    if (ok) {
      await Promise.all([refetchPos(), refetchMyRequests()])
    }
  }

  // ── Public /verify route (no login or wallet required) ────────────────────
  if (isVerifyRoute) {
    return (
      <main className="app">
        <Suspense fallback={<RouteFallback />}>
          <VerifyTransaction
            initialHash={verifyTxParam}
            onReturnHome={() => { window.location.href = '/' }}
          />
        </Suspense>
      </main>
    )
  }

  // ── Auth gate ──────────────────────────────────────────────────────────────
  if (authLoading) {
    return (
      <div style={{ background: '#000', height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#475569', fontFamily: 'inherit', fontSize: '0.9rem' }}>
        Loading…
      </div>
    )
  }
  if (!user) {
    return authView === 'login'
      ? <LoginPage onSwitchToSignup={() => setAuthView('signup')} />
      : <SignupPage onSwitchToLogin={() => setAuthView('login')} />
  }

  return (
    <main className="app">
      {/* ── Header ─────────────────────────────────────────────────── */}
      <header className="header">
        <div className="header-left">
          <span className="logo">🌿</span>
          <div className="brand">
            <h1>CarboCred</h1>
          </div>
          <span className="badge">ERC-1155 Marketplace</span>

          <div className="header-tabs">
            <button className={`nav-link ${currentView === 'marketplace' ? 'active-tab' : ''}`} onClick={() => setCurrentView('marketplace')}>
              Marketplace
            </button>
            <button className={`nav-link ${currentView === 'history' ? 'active-tab' : ''}`} onClick={() => setCurrentView('history')}>
              My History
            </button>
            <button className={`nav-link ${currentView === 'analytics' ? 'active-tab' : ''}`} onClick={() => setCurrentView('analytics')}>
              Analytics
            </button>
            <button className={`nav-link ${currentView === 'verify' ? 'active-tab' : ''}`} onClick={() => setCurrentView('verify')}>
              Verify QR
            </button>
            {isAdmin && (
              <button
                className={`nav-link ${currentView === 'admin' ? 'active-tab' : ''}`}
                onClick={() => setCurrentView('admin')}
                style={{ color: currentView !== 'admin' ? '#10b981' : undefined }}
              >
                🏛 Admin
              </button>
            )}
            <a href="/public-dashboard.html" className="nav-link">Public Dashboard</a>
          </div>
        </div>

        {isConnected ? (
          <div className="header-right">
            {businessName && (
              <div className="profile-btn">
                <span className="profile-icon">👤</span>
                <span className="entity-name">{businessName}</span>
              </div>
            )}
            {isWrongChain && (
              <button className="btn btn-warn" onClick={() => switchChain({ chainId: targetChain.id })}>
                ⚠ Switch to {targetChain.name}
              </button>
            )}
            <button className="btn btn-outline" onClick={() => disconnect()}>Disconnect</button>
            <ThemeToggle />
            <button className="btn btn-outline" onClick={handleLogout} style={{ borderColor: 'rgba(248,113,113,0.3)', color: 'var(--obs-red)' }}>Log Out</button>
          </div>
        ) : (
          <div className="header-right">
            <span style={{ color: 'var(--obs-text-3)', fontSize: '0.8rem' }}>👤 {user.email}</span>
            <button className="btn btn-primary" onClick={handleConnect}>Connect Wallet</button>
            {connectError && <span className="error-text">{connectError.message}</span>}
            <ThemeToggle />
            <button className="btn btn-outline" onClick={handleLogout} style={{ borderColor: 'rgba(248,113,113,0.3)', color: 'var(--obs-red)' }}>Log Out</button>
          </div>
        )}
      </header>

      <BusinessOnboardingModal
        isOpen={needsOnboarding}
        onSubmit={createProfile}
        loading={profileLoading}
        error={profileError}
        accountId={accountId}
      />

      {currentView === 'admin' ? (
        <Suspense fallback={<RouteFallback />}>
          <AdminDashboard token={token} />
        </Suspense>
      ) : currentView === 'analytics' ? (
        <Suspense fallback={<RouteFallback />}>
          <BusinessAnalytics />
        </Suspense>
      ) : currentView === 'history' ? (
        <Suspense fallback={<RouteFallback />}>
          <UserTransactions />
        </Suspense>
      ) : currentView === 'verify' ? (
        <Suspense fallback={<RouteFallback />}>
          <VerifyTransaction onReturnHome={() => setCurrentView('marketplace')} />
        </Suspense>
      ) : currentView === 'purchase-success' ? (
        <PurchaseSuccess
          txHash={lastTxHash}
          onBackToMarket={() => {
            setLastTxHash(null)
            setCurrentView('marketplace')
          }}
        />
      ) : (
        <MarketplacePage
          isConnected={isConnected}
          credits={credits}
          debt={debt}
          netCredits={netCredits}
          availableNetCredits={availableNetCredits}
          posLoading={posLoading}
          listings={listings}
          listLoading={listLoading}
          refetchListings={refetchListings}
          onBuy={handleBuy}
          isPurchasing={isPurchasing}
          purchaseError={purchaseError}
          onCancel={handleCancel}
          isCancelling={isCancelling}
          listAmount={listAmount}
          setListAmount={setListAmount}
          listPriceEth={listPriceEth}
          setListPriceEth={setListPriceEth}
          onList={handleList}
          isListing={isListing}
          listError={listError}
          localListError={localListError}
          calcInputs={calcInputs}
          setCalc={setCalc}
          calcResult={calcResult}
          onAwardSubmit={handleAwardSubmit}
          isSubmitting={isSubmitting}
          awardError={awardError}
          awardResult={result}
          myRequests={myRequests}
          myRequestsLoading={myRequestsLoading}
          myRequestsError={myRequestsError}
          onRefreshRequests={refetchMyRequests}
          events={events}
          wsConnected={wsConnected}
          address={address}
        />
      )}
    </main>
  )
}
