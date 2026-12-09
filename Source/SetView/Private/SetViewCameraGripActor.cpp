#include "SetViewCameraGripActor.h"

ASetViewCameraGripActor::ASetViewCameraGripActor(const FObjectInitializer& ObjectInitializer)
	: Super(ObjectInitializer)
{
	PrimaryActorTick.bCanEverTick = true;
}

void ASetViewCameraGripActor::BeginPlay()
{
	Super::BeginPlay();
	ResetGripFilter();
}

void ASetViewCameraGripActor::Tick(float DeltaTime)
{
	Super::Tick(DeltaTime);
}

void ASetViewCameraGripActor::ResetGripFilter()
{
	// Start from the actor's own transform. The filter used to start at the
	// world origin, so the first updates flew the camera in from (0,0,0).
	CurrentFilteredLocation = GetActorLocation();
	CurrentFilteredRotation = GetActorRotation();
	CurrentVelocity = FVector::ZeroVector;
	bFilterInitialized = true;
}

void ASetViewCameraGripActor::UpdateGripTarget(const FVector& TargetLocation, const FRotator& TargetRotation, float DeltaTime)
{
	if (!(DeltaTime > 0.0f) || !FMath::IsFinite(DeltaTime))
	{
		return;
	}
	if (!bFilterInitialized)
	{
		ResetGripFilter();
	}
	// A hitch (breakpoint, level load) must not become one giant step.
	const float Dt = FMath::Min(DeltaTime, FMath::Max(0.001f, MaxStepSeconds));

	FVector DesiredLocation = TargetLocation;

	// Clamp to crane spherical reach limit if Technocrane
	if (GripType == ESetViewGripRigType::Technocrane)
	{
		const FVector Offset = DesiredLocation - CranePivotLocation;
		if (Offset.Size() > CraneMaxReachCm)
		{
			DesiredLocation = CranePivotLocation + Offset.GetSafeNormal() * CraneMaxReachCm;
		}
	}

	// Mass-spring-damper, integrated implicitly (backward Euler):
	//   v' = (v + dt w^2 (target - x)) / (1 + 2 zeta w dt + w^2 dt^2),  x' = x + dt v'.
	// Stable for any stiffness and step; the explicit update it replaces
	// diverged once w * dt grew past about 2 (a stiff rig on a slow frame).
	const float Omega = FMath::Sqrt(FMath::Max(1.0f, SpringStiffness / FMath::Max(1.0f, MassKg)));
	const float Zeta = FMath::Max(0.0f, DampingRatio);
	const float Denominator = 1.0f + 2.0f * Zeta * Omega * Dt + Omega * Omega * Dt * Dt;
	CurrentVelocity = (CurrentVelocity + (DesiredLocation - CurrentFilteredLocation) * (Omega * Omega * Dt)) / Denominator;
	CurrentFilteredLocation += CurrentVelocity * Dt;

	// Smooth rotational interpolation
	CurrentFilteredRotation = FMath::RInterpTo(CurrentFilteredRotation, TargetRotation, Dt, 12.0f);

	SetActorLocationAndRotation(CurrentFilteredLocation, CurrentFilteredRotation);
}
