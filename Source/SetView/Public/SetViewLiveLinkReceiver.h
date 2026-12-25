#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "Sockets.h"
#include "SocketSubsystem.h"
#include "Common/UdpSocketBuilder.h"
#include "CineCameraActor.h"
#include "SetViewLiveLinkReceiver.generated.h"

USTRUCT(BlueprintType)
struct FSetViewCameraPacket
{
	GENERATED_BODY()

	// Every field has a value: a packet missing a field used to hand Blueprint
	// whatever was on the stack.
	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	FString CameraName;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	FVector Location = FVector::ZeroVector;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	FRotator Rotation = FRotator::ZeroRotator;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	float FocalLength = 35.0f;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	float Aperture = 2.8f;

	/** Centimetres; 0 when the packet carried none. */
	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	float FocusDistanceCm = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	bool bIsRecording = false;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	FString ActiveTakeName;

	/** Which parts the packet actually carried (finite values only). */
	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	bool bHasTransform = false;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	bool bHasFocalLength = false;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	bool bHasAperture = false;

	UPROPERTY(BlueprintReadOnly, Category = "SetView")
	bool bHasFocusDistance = false;
};

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FOnSetViewCameraPacketReceived, const FSetViewCameraPacket&, Packet);

UCLASS(Blueprintable, ClassGroup=(SetView))
class SETVIEW_API ASetViewLiveLinkReceiver : public AActor
{
	GENERATED_BODY()

public:
	ASetViewLiveLinkReceiver();

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "SetView|LiveLink")
	int32 ListenPort = 8000;

	/**
	 * Off: listen on 127.0.0.1 only (SetView's bridge on this computer). On:
	 * every interface, for a bridge on another machine; anyone who can reach
	 * the port can then move the camera.
	 */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "SetView|LiveLink")
	bool bListenOnAllInterfaces = false;

	/** Datagrams handled per frame; the rest wait for the next Tick. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "SetView|LiveLink", meta = (ClampMin = "1"))
	int32 MaxPacketsPerTick = 32;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "SetView|LiveLink")
	TObjectPtr<ACineCameraActor> TargetCameraActor;

	UPROPERTY(BlueprintAssignable, Category = "SetView|LiveLink")
	FOnSetViewCameraPacketReceived OnPacketReceived;

	UFUNCTION(BlueprintCallable, Category = "SetView|LiveLink")
	bool StartListening();

	UFUNCTION(BlueprintCallable, Category = "SetView|LiveLink")
	void StopListening();

protected:
	virtual void BeginPlay() override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;
	virtual void Tick(float DeltaTime) override;

private:
	FSocket* ListenSocket = nullptr;
	TArray<uint8> ReceiveBuffer;
	void ProcessIncomingData(const FString& JsonString);
};
